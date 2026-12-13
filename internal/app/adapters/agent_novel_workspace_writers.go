package adapters

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	agentdomain "InkLore/internal/agent/domain"
	contentdomain "InkLore/internal/content/domain"
	llmdomain "InkLore/internal/llm/domain"
	outlineapp "InkLore/internal/outline/application"
	outlinedomain "InkLore/internal/outline/domain"
	"InkLore/internal/platform/files"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	worldapp "InkLore/internal/worldview/application"
	worlddomain "InkLore/internal/worldview/domain"

	"github.com/google/uuid"
)

type novelOutlineArgs struct {
	Action             string  `json:"action"`
	Level              string  `json:"level"`
	Limit              int     `json:"limit"`
	NodeID             string  `json:"node_id"`
	ParentID           *string `json:"parent_id"`
	TargetID           string  `json:"target_id"`
	Title              string  `json:"title"`
	Summary            *string `json:"summary"`
	Description        *string `json:"description"`
	Status             string  `json:"status"`
	BeatID             string  `json:"beat_id"`
	BeatType           string  `json:"beat_type"`
	HookType           string  `json:"hook_type"`
	Tension            *int64  `json:"tension"`
	ExpectedWords      *int64  `json:"expected_words"`
	SceneID            string  `json:"scene_id"`
	PovEntityID        *string `json:"pov_entity_id"`
	LocationEntityID   *string `json:"location_entity_id"`
	PovEntityName      string  `json:"pov_entity_name"`
	LocationEntityName string  `json:"location_entity_name"`
	ClueID             string  `json:"clue_id"`
	PlantedNodeID      string  `json:"planted_node_id"`
	PlannedRevealNode  *string `json:"planned_reveal_node_id"`
	ClueStatus         string  `json:"clue_status"`
	ToStatus           string  `json:"to_status"`
	Reason             *string `json:"reason"`
}

// NovelOutline reads and mutates outline nodes, beats, scenes, and clues for the bound novel.
func (w AgentNovelWorkspace) NovelOutline(ctx context.Context, sc agentdomain.NovelToolScope, rawArgs json.RawMessage) (map[string]any, error) {
	if w.Outline == nil {
		return nil, errors.New("outline service unavailable")
	}
	var args novelOutlineArgs
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, errToolArg("invalid novel_outline arguments: %v", err)
		}
	}
	switch strings.TrimSpace(args.Action) {
	case "", "read":
		return w.outlineRead(ctx, sc, args)
	case "upsert_node":
		return w.outlineUpsertNode(ctx, sc, args)
	case "upsert_beat":
		return w.outlineUpsertBeat(ctx, sc, args)
	case "upsert_scene":
		return w.outlineUpsertScene(ctx, sc, args)
	case "upsert_clue":
		return w.outlineUpsertClue(ctx, sc, args)
	default:
		return nil, errToolArg("unsupported novel_outline action %q", args.Action)
	}
}

const (
	maxOutlineReadBeats  = 100
	maxOutlineReadScenes = 100
)

func (w AgentNovelWorkspace) outlineRead(ctx context.Context, sc agentdomain.NovelToolScope, args novelOutlineArgs) (map[string]any, error) {
	_, sp, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	if !scope.ValidID(sc.NovelID) {
		return unboundNovelResult("read", map[string]any{
			"nodes":  []map[string]any{},
			"beats":  []map[string]any{},
			"scenes": []map[string]any{},
			"clues":  []map[string]any{},
		}), nil
	}
	limit := clampLimitAdapter(args.Limit, 30, 100)
	nodesRes, err := w.Outline.ListNodes(ctx, sp, sc.NovelID, outlineapp.ListQuery{
		Level: strings.TrimSpace(args.Level),
		Limit: limit,
	})
	if err != nil {
		return nil, err
	}
	cluesRes, err := w.Outline.ListClues(ctx, sp, sc.NovelID, outlineapp.ListQuery{Limit: 100})
	if err != nil {
		return nil, err
	}
	nodes := make([]map[string]any, 0, len(nodesRes.Items))
	for _, n := range nodesRes.Items {
		nodes = append(nodes, outlineNodeMap(n))
	}
	clues := make([]map[string]any, 0, len(cluesRes.Items))
	for _, c := range cluesRes.Items {
		clues = append(clues, outlineClueMap(c))
	}

	chapterIDs := w.resolveOutlineReadChapterIDs(ctx, sp, sc.NovelID, strings.TrimSpace(args.NodeID), strings.TrimSpace(args.Level), nodesRes.Items)
	beats := make([]map[string]any, 0)
	scenes := make([]map[string]any, 0)
	for _, chID := range chapterIDs {
		if len(beats) < maxOutlineReadBeats {
			if beatsRes, bErr := w.Outline.ListBeats(ctx, sp, sc.NovelID, outlineapp.ListQuery{
				NodeID: chID,
				Limit:  maxOutlineReadBeats - len(beats),
			}); bErr == nil {
				for _, b := range beatsRes.Items {
					beats = append(beats, outlineBeatMap(b))
				}
			}
		}
		if len(scenes) < maxOutlineReadScenes {
			if scenesRes, sErr := w.Outline.ListScenes(ctx, sp, sc.NovelID, outlineapp.ListQuery{
				NodeID: chID,
				Limit:  maxOutlineReadScenes - len(scenes),
			}); sErr == nil {
				for _, s := range scenesRes.Items {
					scenes = append(scenes, outlineSceneMap(s))
				}
			}
		}
		if len(beats) >= maxOutlineReadBeats && len(scenes) >= maxOutlineReadScenes {
			break
		}
	}

	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "read",
		"nodes":    nodes,
		"beats":    beats,
		"scenes":   scenes,
		"clues":    clues,
	}, nil
}

func (w AgentNovelWorkspace) resolveOutlineReadChapterIDs(ctx context.Context, sp scope.Principal, novelID, rawNodeID, rawLevel string, loadedNodes []outlinedomain.Node) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0)
	addID := func(id string) {
		if id == "" {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}

	chapterPool := loadedNodes
	ensureChapters := func() []outlinedomain.Node {
		if rawLevel == "" {
			return chapterPool
		}
		if chRes, err := w.Outline.ListNodes(ctx, sp, novelID, outlineapp.ListQuery{Level: "chapter", Limit: 100}); err == nil {
			chapterPool = chRes.Items
		}
		return chapterPool
	}

	if scope.ValidID(rawNodeID) {
		var matched *outlinedomain.Node
		for i := range loadedNodes {
			if loadedNodes[i].ID == rawNodeID {
				matched = &loadedNodes[i]
				break
			}
		}
		if matched == nil && rawLevel != "" {
			if allRes, err := w.Outline.ListNodes(ctx, sp, novelID, outlineapp.ListQuery{Limit: 100}); err == nil {
				for i := range allRes.Items {
					if allRes.Items[i].ID == rawNodeID {
						matched = &allRes.Items[i]
						break
					}
				}
			}
		}
		if matched == nil || matched.Level == "chapter" {
			addID(rawNodeID)
			return out
		}
		pool := ensureChapters()
		if matched.Level == "volume" {
			for _, n := range pool {
				if n.DeletedAt == nil && n.Level == "chapter" && n.ParentID != nil && *n.ParentID == rawNodeID {
					addID(n.ID)
				}
			}
			return out
		}
		// master node: aggregate across all chapters
		for _, n := range pool {
			if n.DeletedAt == nil && n.Level == "chapter" {
				addID(n.ID)
			}
		}
		return out
	}

	for _, n := range loadedNodes {
		if n.DeletedAt == nil && n.Level == "chapter" {
			addID(n.ID)
		}
	}
	return out
}

func (w AgentNovelWorkspace) ensureMasterOutlineNode(ctx context.Context, ip identity.Principal, sp scope.Principal, novelID string) (string, error) {
	masters, err := w.Outline.ListNodes(ctx, sp, novelID, outlineapp.ListQuery{Level: "master", Limit: 5})
	if err != nil {
		return "", err
	}
	if len(masters.Items) > 0 {
		return masters.Items[0].ID, nil
	}
	title := "主线大纲"
	if w.Content != nil {
		if novel, nErr := w.Content.GetNovel(ctx, ip, novelID); nErr == nil && strings.TrimSpace(novel.Title) != "" {
			title = novel.Title
		}
	}
	master, err := w.Outline.CreateNode(ctx, sp, novelID, outlinedomain.CreateNode{
		Level:    "master",
		TargetID: novelID,
		Title:    title,
	})
	if err != nil {
		return "", err
	}
	return master.ID, nil
}

func (w AgentNovelWorkspace) outlineUpsertNode(ctx context.Context, sc agentdomain.NovelToolScope, args novelOutlineArgs) (map[string]any, error) {
	ip, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	nid := strings.TrimSpace(args.NodeID)
	if nid != "" {
		cur, err := w.Outline.GetNode(ctx, sp, nid)
		if err != nil || cur.NovelID != sc.NovelID {
			return nil, errToolArg("outline node not found in current novel")
		}
		summary := cur.Summary
		if args.Summary != nil {
			summary = *args.Summary
		} else if args.Description != nil {
			summary = *args.Description
		}
		source, err := seenWorkspaceSource(sc, "outline", "node", cur.ID, cur.Revision, "")
		if err != nil {
			return nil, err
		}
		updated, err := w.Outline.UpdateNode(ctx, sp, nid, outlinedomain.UpdateNode{
			ExpectedRevision: source.SourceRevision,
			Title:            firstNonEmpty(args.Title, cur.Title),
			Summary:          summary,
			Status:           firstNonEmpty(args.Status, cur.Status),
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"ok":       true,
			"novel_id": sc.NovelID,
			"action":   "upsert_node",
			"node":     outlineNodeMap(updated),
		}, nil
	}

	level := strings.TrimSpace(args.Level)
	if level == "" {
		return nil, errToolArg("level is required when creating an outline node")
	}
	title := strings.TrimSpace(args.Title)
	if title == "" {
		return nil, errToolArg("title is required when creating an outline node")
	}
	targetID := strings.TrimSpace(args.TargetID)
	parentID := args.ParentID
	if parentID != nil && strings.TrimSpace(*parentID) == "" {
		parentID = nil
	}
	if level == "master" && targetID == "" {
		targetID = sc.NovelID
	}
	if level == "volume" && parentID == nil {
		masterID, err := w.ensureMasterOutlineNode(ctx, ip, sp, sc.NovelID)
		if err != nil {
			return nil, err
		}
		parentID = &masterID
	}
	summary := derefOptionalString(args.Summary, derefOptionalString(args.Description, ""))
	created, err := w.Outline.CreateNode(ctx, sp, sc.NovelID, outlinedomain.CreateNode{
		ParentID: parentID,
		Level:    level,
		TargetID: targetID,
		Title:    title,
		Summary:  summary,
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "upsert_node",
		"node":     outlineNodeMap(created),
	}, nil
}

func (w AgentNovelWorkspace) outlineUpsertBeat(ctx context.Context, sc agentdomain.NovelToolScope, args novelOutlineArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	bid := strings.TrimSpace(args.BeatID)
	if bid != "" {
		cur, err := w.Outline.GetBeat(ctx, sp, bid)
		if err != nil || cur.NovelID != sc.NovelID {
			return nil, errToolArg("outline beat not found in current novel")
		}
		desc := cur.Description
		if args.Description != nil {
			desc = *args.Description
		} else if args.Summary != nil {
			desc = *args.Summary
		}
		tension := cur.Tension
		if args.Tension != nil {
			tension = *args.Tension
		}
		expectedWords := cur.ExpectedWords
		if args.ExpectedWords != nil {
			expectedWords = *args.ExpectedWords
		}
		source, err := seenWorkspaceSource(sc, "outline", "beat", cur.ID, cur.Revision, "")
		if err != nil {
			return nil, err
		}
		updated, err := w.Outline.UpdateBeat(ctx, sp, bid, outlinedomain.UpdateBeat{
			ExpectedRevision: source.SourceRevision,
			NodeID:           firstNonEmpty(args.NodeID, cur.NodeID),
			Title:            firstNonEmpty(args.Title, cur.Title),
			Description:      desc,
			BeatType:         firstNonEmpty(args.BeatType, cur.BeatType),
			HookType:         firstNonEmpty(args.HookType, cur.HookType),
			Tension:          tension,
			ExpectedWords:    expectedWords,
			Status:           firstNonEmpty(args.Status, cur.Status),
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"ok":       true,
			"novel_id": sc.NovelID,
			"action":   "upsert_beat",
			"beat":     outlineBeatMap(updated),
		}, nil
	}
	var tension, expectedWords int64
	if args.Tension != nil {
		tension = *args.Tension
	}
	if args.ExpectedWords != nil {
		expectedWords = *args.ExpectedWords
	}
	created, err := w.Outline.CreateBeat(ctx, sp, sc.NovelID, outlinedomain.CreateBeat{
		NodeID:        strings.TrimSpace(args.NodeID),
		Title:         strings.TrimSpace(args.Title),
		Description:   derefOptionalString(args.Description, derefOptionalString(args.Summary, "")),
		BeatType:      firstNonEmpty(args.BeatType, "setup"),
		HookType:      firstNonEmpty(args.HookType, "none"),
		Tension:       tension,
		ExpectedWords: expectedWords,
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "upsert_beat",
		"beat":     outlineBeatMap(created),
	}, nil
}

func (w AgentNovelWorkspace) outlineUpsertScene(ctx context.Context, sc agentdomain.NovelToolScope, args novelOutlineArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	povID, err := w.resolveOptionalEntityID(ctx, sp, sc.NovelID, args.PovEntityID, args.PovEntityName)
	if err != nil {
		return nil, err
	}
	locID, err := w.resolveOptionalEntityID(ctx, sp, sc.NovelID, args.LocationEntityID, args.LocationEntityName)
	if err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(args.SceneID)
	if sid != "" {
		cur, err := w.Outline.GetScene(ctx, sp, sid)
		if err != nil || cur.NovelID != sc.NovelID {
			return nil, errToolArg("outline scene not found in current novel")
		}
		summary := cur.Summary
		if args.Summary != nil {
			summary = *args.Summary
		} else if args.Description != nil {
			summary = *args.Description
		}
		if povID == nil {
			povID = cur.PovEntityID
		}
		if locID == nil {
			locID = cur.LocationEntityID
		}
		source, err := seenWorkspaceSource(sc, "outline", "scene", cur.ID, cur.Revision, "")
		if err != nil {
			return nil, err
		}
		updated, err := w.Outline.UpdateScene(ctx, sp, sid, outlinedomain.UpdateScene{
			ExpectedRevision: source.SourceRevision,
			NodeID:           firstNonEmpty(args.NodeID, cur.NodeID),
			Title:            firstNonEmpty(args.Title, cur.Title),
			Summary:          summary,
			PovEntityID:      povID,
			LocationEntityID: locID,
			SourceRevision:   cur.SourceRevision,
			SourceHash:       cur.SourceHash,
			StartOffset:      cur.StartOffset,
			EndOffset:        cur.EndOffset,
			Status:           firstNonEmpty(args.Status, cur.Status),
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"ok":       true,
			"novel_id": sc.NovelID,
			"action":   "upsert_scene",
			"scene":    outlineSceneMap(updated),
		}, nil
	}
	created, err := w.Outline.CreateScene(ctx, sp, sc.NovelID, outlinedomain.CreateScene{
		NodeID:           strings.TrimSpace(args.NodeID),
		Title:            strings.TrimSpace(args.Title),
		Summary:          derefOptionalString(args.Summary, derefOptionalString(args.Description, "")),
		PovEntityID:      povID,
		LocationEntityID: locID,
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "upsert_scene",
		"scene":    outlineSceneMap(created),
	}, nil
}

func normalizeClueStatusAlias(raw, currentStatus string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	switch s {
	case "":
		return ""
	case "planned", "planted", "developing", "revealed", "closed", "abandoned":
		return s
	case "hinted", "foreshadow", "foreshadowed", "buried", "seed", "seeded":
		if currentStatus == "" || currentStatus == "planned" || currentStatus == "planted" {
			return "planted"
		}
		return "developing"
	case "active", "progress", "progressing", "ongoing":
		return "developing"
	case "resolved", "paid_off", "payoff", "fulfilled":
		return "revealed"
	case "done", "completed", "finished":
		return "closed"
	case "dropped", "cancelled", "canceled":
		return "abandoned"
	default:
		return s
	}
}

func (w AgentNovelWorkspace) outlineUpsertClue(ctx context.Context, sc agentdomain.NovelToolScope, args novelOutlineArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	nodesRes, err := w.Outline.ListNodes(ctx, sp, sc.NovelID, outlineapp.ListQuery{Limit: 100})
	if err != nil {
		return nil, err
	}
	nodeByID := make(map[string]outlinedomain.Node, len(nodesRes.Items))
	chapterByID := make(map[string]outlinedomain.Node)
	chapterByTargetID := make(map[string]outlinedomain.Node)
	chapterNodes := make([]outlinedomain.Node, 0)
	for _, n := range nodesRes.Items {
		nodeByID[n.ID] = n
		if n.Level == "chapter" {
			chapterByID[n.ID] = n
			chapterNodes = append(chapterNodes, n)
			if strings.TrimSpace(n.TargetID) != "" {
				chapterByTargetID[strings.TrimSpace(n.TargetID)] = n
			}
		}
	}
	resolveChapterNodeID := func(rawID string) (string, bool, string) {
		id := strings.TrimSpace(rawID)
		if id == "" {
			return "", false, ""
		}
		if _, ok := chapterByID[id]; ok {
			return id, true, ""
		}
		if mapped, ok := chapterByTargetID[id]; ok {
			return mapped.ID, true, ""
		}
		if n, ok := nodeByID[id]; ok {
			if n.Level == "scene" && n.ParentID != nil {
				parentID := strings.TrimSpace(*n.ParentID)
				if _, ok := chapterByID[parentID]; ok {
					return parentID, true, ""
				}
			}
			return "", false, fmt.Sprintf("outline node %q has level %q (only level=\"chapter\" outline nodes are accepted for clues)", id, n.Level)
		}
		return "", false, fmt.Sprintf("node %q is not a chapter outline node", id)
	}
	formatChapterHints := func() string {
		if len(chapterNodes) == 0 {
			return "none (create a chapter outline node first via novel_outline action=upsert_node level=chapter)"
		}
		limit := min(6, len(chapterNodes))
		parts := make([]string, 0, limit)
		for i := 0; i < limit; i++ {
			parts = append(parts, fmt.Sprintf("%s (%s)", chapterNodes[i].ID, chapterNodes[i].Title))
		}
		return strings.Join(parts, "; ")
	}

	var warnings []string
	var resolvedRevealPtr *string
	revealUpdated := false
	if args.PlannedRevealNode != nil {
		rawReveal := strings.TrimSpace(*args.PlannedRevealNode)
		if rawReveal == "" {
			revealUpdated = true
			resolvedRevealPtr = nil
		} else if chID, ok, reason := resolveChapterNodeID(rawReveal); ok {
			revealUpdated = true
			resolvedRevealPtr = &chID
		} else {
			warnings = append(warnings, fmt.Sprintf("ignored planned_reveal_node_id: %s; available chapter outline nodes: %s", reason, formatChapterHints()))
		}
	}

	cid := strings.TrimSpace(args.ClueID)
	rawNextStatus := firstNonEmpty(args.ClueStatus, args.ToStatus)
	var clue outlinedomain.Clue
	if cid != "" {
		cur, err := w.Outline.GetClue(ctx, sp, cid)
		if err != nil || cur.NovelID != sc.NovelID {
			return nil, errToolArg("outline clue not found in current novel")
		}
		source, err := seenWorkspaceSource(sc, "outline", "clue", cur.ID, cur.Revision, "")
		if err != nil {
			return nil, err
		}
		clue = cur
		hasMetaPatch := strings.TrimSpace(args.Title) != "" || args.Description != nil || args.Summary != nil || revealUpdated
		if hasMetaPatch {
			desc := cur.Description
			if args.Description != nil {
				desc = *args.Description
			} else if args.Summary != nil {
				desc = *args.Summary
			}
			reveal := cur.PlannedRevealNodeID
			if revealUpdated {
				reveal = resolvedRevealPtr
			}
			clue, err = w.Outline.UpdateClue(ctx, sp, cid, outlinedomain.UpdateClue{
				ExpectedRevision:    source.SourceRevision,
				Title:               firstNonEmpty(args.Title, cur.Title),
				Description:         desc,
				PlannedRevealNodeID: reveal,
			})
			if err != nil {
				return nil, err
			}
		}
	} else {
		clue, err = w.Outline.CreateClue(ctx, sp, sc.NovelID, outlinedomain.CreateClue{
			Title:               strings.TrimSpace(args.Title),
			Description:         derefOptionalString(args.Description, derefOptionalString(args.Summary, "")),
			PlannedRevealNodeID: resolvedRevealPtr,
		})
		if err != nil {
			return nil, err
		}
	}

	nextStatus := normalizeClueStatusAlias(rawNextStatus, clue.Status)
	if nextStatus != "" && nextStatus != clue.Status {
		var nodePtr *string
		if nextStatus != "abandoned" {
			candidate := firstNonEmpty(args.NodeID, args.PlantedNodeID)
			if candidate != "" {
				chID, ok, reason := resolveChapterNodeID(candidate)
				if !ok {
					return nil, errToolArg("invalid node_id for clue transition: %s. Available chapter outline nodes: %s", reason, formatChapterHints())
				}
				nodePtr = &chID
			} else if clue.LastNodeID != nil && strings.TrimSpace(*clue.LastNodeID) != "" {
				lastID := strings.TrimSpace(*clue.LastNodeID)
				nodePtr = &lastID
			} else if clue.PlantedNodeID != nil && strings.TrimSpace(*clue.PlantedNodeID) != "" {
				plantedID := strings.TrimSpace(*clue.PlantedNodeID)
				nodePtr = &plantedID
			} else {
				return nil, errToolArg("clue_status transition to %q requires node_id (a level=\"chapter\" outline node UUID). Available chapter outline nodes: %s", nextStatus, formatChapterHints())
			}
		}
		reasonPtr := args.Reason
		if nextStatus == "abandoned" && (reasonPtr == nil || strings.TrimSpace(*reasonPtr) == "") {
			fallbackReason := "abandoned"
			reasonPtr = &fallbackReason
		}
		clue, err = w.Outline.TransitionClue(ctx, sp, clue.ID, outlinedomain.TransitionClue{
			ExpectedRevision: clue.Revision,
			ToStatus:         nextStatus,
			NodeID:           nodePtr,
			Reason:           reasonPtr,
		})
		if err != nil {
			return nil, err
		}
	}
	out := map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "upsert_clue",
		"clue":     outlineClueMap(clue),
	}
	if len(warnings) > 0 {
		out["message"] = strings.Join(warnings, "; ")
	}
	return out, nil
}

type novelWorldviewRelationArg struct {
	RelationID   string  `json:"relation_id"`
	SubjectID    string  `json:"subject_id"`
	SubjectName  string  `json:"subject_name"`
	ObjectID     string  `json:"object_id"`
	ObjectName   string  `json:"object_name"`
	Predicate    string  `json:"predicate"`
	RelationType string  `json:"relation_type"`
	Description  *string `json:"description"`
	Weight       *int64  `json:"weight"`
	Status       string  `json:"status"`
}

type novelWorldviewArgs struct {
	Action                string                      `json:"action"`
	Keyword               string                      `json:"keyword"`
	Limit                 int                         `json:"limit"`
	EntityID              string                      `json:"entity_id"`
	Name                  string                      `json:"name"`
	Title                 string                      `json:"title"`
	Description           *string                     `json:"description"`
	Aliases               *[]string                   `json:"aliases"`
	RoleType              string                      `json:"role_type"`
	Category              string                      `json:"category"`
	Status                string                      `json:"status"`
	PortraitFileID        *string                     `json:"portrait_file_id"`
	Profile               map[string]any              `json:"profile"`
	RelationID            string                      `json:"relation_id"`
	SubjectID             string                      `json:"subject_id"`
	SubjectName           string                      `json:"subject_name"`
	ObjectID              string                      `json:"object_id"`
	ObjectName            string                      `json:"object_name"`
	Predicate             string                      `json:"predicate"`
	RelationType          string                      `json:"relation_type"`
	Weight                *int64                      `json:"weight"`
	Relations             []novelWorldviewRelationArg `json:"relations"`
	ExpectedWorldRevision int64                       `json:"expected_world_revision"`
	FactProposals         []worlddomain.FactProposal  `json:"fact_proposals"`
	FactStatements        []string                    `json:"fact_statements"`
}

// NovelWorldview queries entities/relations/facts and upserts/deletes characters, lore, relations, and fact checks.
func (w AgentNovelWorkspace) NovelWorldview(ctx context.Context, sc agentdomain.NovelToolScope, rawArgs json.RawMessage) (map[string]any, error) {
	if w.Worldview == nil {
		return nil, errors.New("worldview service unavailable")
	}
	var args novelWorldviewArgs
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, errToolArg("invalid novel_worldview arguments: %v", err)
		}
	}
	switch strings.TrimSpace(args.Action) {
	case "", "query":
		return w.worldviewQuery(ctx, sc, args)
	case "upsert_character":
		return w.worldviewUpsertCharacter(ctx, sc, args)
	case "upsert_lore":
		return w.worldviewUpsertLore(ctx, sc, args)
	case "upsert_relation":
		return w.worldviewUpsertRelation(ctx, sc, args)
	case "batch_upsert_relations":
		return w.worldviewBatchUpsertRelations(ctx, sc, args)
	case "delete_relation":
		return w.worldviewDeleteRelation(ctx, sc, args)
	case "check_facts":
		return w.worldviewCheckFacts(ctx, sc, args)
	default:
		return nil, errToolArg("unsupported novel_worldview action %q", args.Action)
	}
}

func (w AgentNovelWorkspace) worldviewQuery(ctx context.Context, sc agentdomain.NovelToolScope, args novelWorldviewArgs) (map[string]any, error) {
	_, sp, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	if !scope.ValidID(sc.NovelID) {
		return unboundNovelResult("query", map[string]any{
			"entities":          []map[string]any{},
			"relations":         []map[string]any{},
			"unlinked_entities": []map[string]any{},
		}), nil
	}
	limit := clampLimitAdapter(args.Limit, 20, 50)
	res, err := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{
		RecordBudget: 200,
		TokenBudget:  40000,
	})
	if err != nil {
		return nil, err
	}
	entityNames := make(map[string]string, len(res.Entities))
	connectedIDs := make(map[string]bool, len(res.Entities))
	for _, e := range res.Entities {
		entityNames[e.ID] = e.Name
	}
	for _, rel := range res.Relations {
		if rel.DeletedAt == nil && rel.Status == "active" {
			connectedIDs[rel.SubjectID] = true
			connectedIDs[rel.ObjectID] = true
		}
	}
	kw := strings.ToLower(strings.TrimSpace(args.Keyword))
	entities := make([]map[string]any, 0)
	unlinked := make([]map[string]any, 0)
	includedIDs := make(map[string]bool)
	for _, e := range res.Entities {
		if e.DeletedAt == nil && !connectedIDs[e.ID] && len(unlinked) < limit {
			if kw == "" || entityMatchesKeyword(e, kw) {
				unlinkedItem := map[string]any{
					"id":   e.ID,
					"name": e.Name,
					"kind": e.Kind,
				}
				if e.Kind == "character" {
					unlinkedItem["role_type"] = e.RoleType
				} else {
					unlinkedItem["category"] = e.Category
				}
				unlinked = append(unlinked, unlinkedItem)
			}
		}
		if kw != "" && !entityMatchesKeyword(e, kw) {
			continue
		}
		entities = append(entities, worldviewEntityMap(e))
		includedIDs[e.ID] = true
		if len(entities) >= limit {
			break
		}
	}
	relations := make([]map[string]any, 0)
	for _, rel := range res.Relations {
		if kw != "" && !includedIDs[rel.SubjectID] && !includedIDs[rel.ObjectID] &&
			!strings.Contains(strings.ToLower(rel.Predicate), kw) &&
			!strings.Contains(strings.ToLower(rel.Description), kw) {
			continue
		}
		relations = append(relations, map[string]any{
			"id":            rel.ID,
			"subject_id":    rel.SubjectID,
			"subject_name":  entityNames[rel.SubjectID],
			"relation_type": rel.Predicate,
			"predicate":     rel.Predicate,
			"object_id":     rel.ObjectID,
			"object_name":   entityNames[rel.ObjectID],
			"description":   rel.Description,
			"weight":        rel.Weight,
			"status":        rel.Status,
			"revision":      rel.Revision,
		})
		if len(relations) >= limit {
			break
		}
	}
	facts := make([]map[string]any, 0)
	for _, h := range res.Heads {
		val := factValueString(h.Value)
		if kw != "" && !includedIDs[h.SubjectID] &&
			!strings.Contains(strings.ToLower(h.FactKey), kw) &&
			!strings.Contains(strings.ToLower(val), kw) {
			continue
		}
		facts = append(facts, map[string]any{
			"id":           h.ID,
			"subject_id":   h.SubjectID,
			"subject_name": entityNames[h.SubjectID],
			"fact_key":     h.FactKey,
			"revision":     h.Revision,
			"predicate":    h.Predicate,
			"value":        val,
		})
		if len(facts) >= limit {
			break
		}
	}
	return map[string]any{
		"ok":                true,
		"novel_id":          sc.NovelID,
		"action":            "query",
		"world_revision":    res.WorldRevision,
		"entities":          entities,
		"relations":         relations,
		"unlinked_entities": unlinked,
		"facts":             facts,
	}, nil
}

func (w AgentNovelWorkspace) worldviewUpsertCharacter(ctx context.Context, sc agentdomain.NovelToolScope, args novelWorldviewArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	targetID := strings.TrimSpace(args.EntityID)
	name := strings.TrimSpace(firstNonEmpty(args.Name, args.Title))
	if targetID == "" && name != "" {
		ctxRes, rErr := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{RecordBudget: 200, TokenBudget: 40000})
		if rErr != nil {
			return nil, rErr
		}
		if matched, ok := findEntityByNameOrID(ctxRes.Entities, "", name, "character"); ok {
			targetID = matched.ID
		}
	}
	if targetID != "" {
		cur, err := w.Worldview.GetEntity(ctx, sp, "character", targetID)
		if err != nil || cur.NovelID != sc.NovelID {
			return nil, errToolArg("character not found in current novel")
		}
		aliases := cur.Aliases
		if args.Aliases != nil {
			aliases = *args.Aliases
		}
		if aliases == nil {
			aliases = []string{}
		}
		portrait := args.PortraitFileID
		if portrait == nil {
			portrait = cur.PortraitFileID
		}
		source, err := seenWorkspaceSource(sc, "worldview", "entity", cur.ID, cur.Revision, "")
		if err != nil {
			return nil, err
		}
		updated, err := w.Worldview.UpdateCharacter(ctx, sp, targetID, worlddomain.UpdateCharacter{
			ExpectedRevision: source.SourceRevision,
			Name:             firstNonEmpty(name, cur.Name),
			Description:      derefOptionalString(args.Description, cur.Description),
			Aliases:          aliases,
			RoleType:         firstNonEmpty(args.RoleType, cur.RoleType),
			Status:           firstNonEmpty(args.Status, cur.Status),
			PortraitFileID:   portrait,
			Profile:          args.Profile,
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"ok":       true,
			"novel_id": sc.NovelID,
			"action":   "upsert_character",
			"entity":   worldviewCharacterMap(updated),
		}, nil
	}
	if name == "" {
		return nil, errToolArg("name is required when creating a character")
	}
	aliases := []string{}
	if args.Aliases != nil {
		aliases = *args.Aliases
	}
	created, err := w.Worldview.CreateCharacter(ctx, sp, sc.NovelID, worlddomain.CreateCharacter{
		Name:           name,
		Description:    derefOptionalString(args.Description, ""),
		Aliases:        aliases,
		RoleType:       firstNonEmpty(args.RoleType, "supporting"),
		PortraitFileID: normalizeOptionalIDPtr(args.PortraitFileID),
		Profile:        args.Profile,
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "upsert_character",
		"entity":   worldviewCharacterMap(created),
	}, nil
}

func (w AgentNovelWorkspace) worldviewUpsertLore(ctx context.Context, sc agentdomain.NovelToolScope, args novelWorldviewArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	targetID := strings.TrimSpace(args.EntityID)
	title := strings.TrimSpace(firstNonEmpty(args.Title, args.Name))
	if targetID == "" && title != "" {
		ctxRes, rErr := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{RecordBudget: 200, TokenBudget: 40000})
		if rErr != nil {
			return nil, rErr
		}
		if matched, ok := findEntityByNameOrID(ctxRes.Entities, "", title, "lore"); ok {
			targetID = matched.ID
		}
	}
	if targetID != "" {
		cur, err := w.Worldview.GetEntity(ctx, sp, "lore", targetID)
		if err != nil || cur.NovelID != sc.NovelID {
			return nil, errToolArg("lore entry not found in current novel")
		}
		portrait := args.PortraitFileID
		if portrait == nil {
			portrait = cur.PortraitFileID
		}
		source, err := seenWorkspaceSource(sc, "worldview", "entity", cur.ID, cur.Revision, "")
		if err != nil {
			return nil, err
		}
		updated, err := w.Worldview.UpdateLore(ctx, sp, targetID, worlddomain.UpdateLore{
			ExpectedRevision: source.SourceRevision,
			Title:            firstNonEmpty(title, cur.Name),
			Description:      derefOptionalString(args.Description, cur.Description),
			Category:         firstNonEmpty(args.Category, cur.Category),
			Status:           firstNonEmpty(args.Status, cur.Status),
			PortraitFileID:   portrait,
			Profile:          args.Profile,
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"ok":       true,
			"novel_id": sc.NovelID,
			"action":   "upsert_lore",
			"entity":   worldviewLoreMap(updated),
		}, nil
	}
	if title == "" {
		return nil, errToolArg("title is required when creating a lore entry")
	}
	created, err := w.Worldview.CreateLore(ctx, sp, sc.NovelID, worlddomain.CreateLore{
		Title:          title,
		Description:    derefOptionalString(args.Description, ""),
		Category:       firstNonEmpty(args.Category, "other"),
		PortraitFileID: normalizeOptionalIDPtr(args.PortraitFileID),
		Profile:        args.Profile,
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "upsert_lore",
		"entity":   worldviewLoreMap(created),
	}, nil
}

func (w AgentNovelWorkspace) upsertSingleRelation(
	ctx context.Context,
	sp scope.Principal,
	sc agentdomain.NovelToolScope,
	entities []worlddomain.Entity,
	relations *[]worlddomain.Relation,
	item novelWorldviewRelationArg,
) (map[string]any, string, error) {
	subject, ok := findEntityByNameOrID(entities, item.SubjectID, item.SubjectName, "")
	if !ok {
		return nil, "", errToolArg("subject entity %q not found in worldview; create the character or lore entry first", firstNonEmpty(item.SubjectName, item.SubjectID))
	}
	object, ok := findEntityByNameOrID(entities, item.ObjectID, item.ObjectName, "")
	if !ok {
		return nil, "", errToolArg("object entity %q not found in worldview; create the character or lore entry first", firstNonEmpty(item.ObjectName, item.ObjectID))
	}
	if subject.ID == object.ID {
		return nil, "", errToolArg("subject and object entities cannot be the same")
	}
	predicate := firstNonEmpty(item.Predicate, item.RelationType)
	if predicate == "" {
		return nil, "", errToolArg("predicate or relation_type is required for upsert_relation")
	}
	var existing *worlddomain.Relation
	var existingIdx = -1
	relID := strings.TrimSpace(item.RelationID)
	for i := range *relations {
		r := &(*relations)[i]
		if relID != "" && r.ID == relID {
			existing = r
			existingIdx = i
			break
		}
		if r.DeletedAt == nil && r.Status == "active" && r.SubjectID == subject.ID && r.ObjectID == object.ID && strings.EqualFold(r.Predicate, predicate) {
			existing = r
			existingIdx = i
			break
		}
	}
	if existing != nil {
		weight := existing.Weight
		if item.Weight != nil {
			weight = *item.Weight
		}
		source, err := seenWorkspaceSource(sc, "worldview", "relation", existing.ID, existing.Revision, "")
		if err != nil {
			return nil, "", err
		}
		updated, err := w.Worldview.UpdateRelation(ctx, sp, existing.ID, worlddomain.UpdateRelation{
			ExpectedRevision: source.SourceRevision,
			SubjectID:        subject.ID,
			Predicate:        predicate,
			ObjectID:         object.ID,
			Description:      derefOptionalString(item.Description, existing.Description),
			Weight:           weight,
			Status:           firstNonEmpty(item.Status, existing.Status),
		})
		if err != nil {
			return nil, "", err
		}
		if existingIdx >= 0 {
			(*relations)[existingIdx] = updated
		}
		return map[string]any{
			"id":           updated.ID,
			"subject_id":   updated.SubjectID,
			"subject_name": subject.Name,
			"predicate":    updated.Predicate,
			"object_id":    updated.ObjectID,
			"object_name":  object.Name,
			"description":  updated.Description,
			"weight":       updated.Weight,
			"status":       updated.Status,
			"revision":     updated.Revision,
			"operation":    "updated",
		}, "updated", nil
	}
	var weight int64 = 60
	if item.Weight != nil {
		weight = *item.Weight
	}
	created, err := w.Worldview.CreateRelation(ctx, sp, sc.NovelID, worlddomain.CreateRelation{
		SubjectID:   subject.ID,
		Predicate:   predicate,
		ObjectID:    object.ID,
		Description: derefOptionalString(item.Description, ""),
		Weight:      weight,
	})
	if err != nil {
		return nil, "", err
	}
	*relations = append(*relations, created)
	return map[string]any{
		"id":           created.ID,
		"subject_id":   created.SubjectID,
		"subject_name": subject.Name,
		"predicate":    created.Predicate,
		"object_id":    created.ObjectID,
		"object_name":  object.Name,
		"description":  created.Description,
		"weight":       created.Weight,
		"status":       created.Status,
		"revision":     created.Revision,
		"operation":    "created",
	}, "created", nil
}

func (w AgentNovelWorkspace) worldviewUpsertRelation(ctx context.Context, sc agentdomain.NovelToolScope, args novelWorldviewArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	res, err := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{
		RecordBudget: 250,
		TokenBudget:  50000,
	})
	if err != nil {
		return nil, err
	}
	rels := append([]worlddomain.Relation(nil), res.Relations...)
	relMap, op, err := w.upsertSingleRelation(ctx, sp, sc, res.Entities, &rels, novelWorldviewRelationArg{
		RelationID:   args.RelationID,
		SubjectID:    args.SubjectID,
		SubjectName:  args.SubjectName,
		ObjectID:     args.ObjectID,
		ObjectName:   args.ObjectName,
		Predicate:    args.Predicate,
		RelationType: args.RelationType,
		Description:  args.Description,
		Weight:       args.Weight,
		Status:       args.Status,
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":        true,
		"novel_id":  sc.NovelID,
		"action":    "upsert_relation",
		"operation": op,
		"relation":  relMap,
	}, nil
}

func (w AgentNovelWorkspace) worldviewBatchUpsertRelations(ctx context.Context, sc agentdomain.NovelToolScope, args novelWorldviewArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	if len(args.Relations) == 0 {
		return nil, errToolArg("relations array is required and cannot be empty for batch_upsert_relations")
	}
	if len(args.Relations) > 25 {
		return nil, errToolArg("batch_upsert_relations supports at most 25 relations per call")
	}
	res, err := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{
		RecordBudget: 250,
		TokenBudget:  50000,
	})
	if err != nil {
		return nil, err
	}
	rels := append([]worlddomain.Relation(nil), res.Relations...)
	savedItems := make([]map[string]any, 0, len(args.Relations))
	for _, item := range args.Relations {
		relMap, _, err := w.upsertSingleRelation(ctx, sp, sc, res.Entities, &rels, item)
		if err != nil {
			return nil, err
		}
		savedItems = append(savedItems, relMap)
	}
	return map[string]any{
		"ok":          true,
		"novel_id":    sc.NovelID,
		"action":      "batch_upsert_relations",
		"saved_count": len(savedItems),
		"relations":   savedItems,
	}, nil
}

func (w AgentNovelWorkspace) worldviewDeleteRelation(ctx context.Context, sc agentdomain.NovelToolScope, args novelWorldviewArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	res, err := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{
		RecordBudget: 250,
		TokenBudget:  50000,
	})
	if err != nil {
		return nil, err
	}
	entityNames := make(map[string]string, len(res.Entities))
	for _, e := range res.Entities {
		entityNames[e.ID] = e.Name
	}

	var target *worlddomain.Relation
	relID := strings.TrimSpace(args.RelationID)
	if relID != "" {
		for i := range res.Relations {
			r := &res.Relations[i]
			if r.ID == relID && r.DeletedAt == nil {
				target = r
				break
			}
		}
	} else {
		subject, okSub := findEntityByNameOrID(res.Entities, args.SubjectID, args.SubjectName, "")
		object, okObj := findEntityByNameOrID(res.Entities, args.ObjectID, args.ObjectName, "")
		predicate := firstNonEmpty(args.Predicate, args.RelationType)
		if okSub && okObj {
			for i := range res.Relations {
				r := &res.Relations[i]
				if r.DeletedAt != nil {
					continue
				}
				if r.SubjectID == subject.ID && r.ObjectID == object.ID && (predicate == "" || strings.EqualFold(r.Predicate, predicate)) {
					target = r
					break
				}
			}
		}
	}
	if target == nil {
		return nil, errToolArg("relation not found in current novel")
	}
	source, err := seenWorkspaceSource(sc, "worldview", "relation", target.ID, target.Revision, "")
	if err != nil {
		return nil, err
	}
	deletedRel, err := w.Worldview.DeleteRelation(ctx, sp, target.ID, source.SourceRevision)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "delete_relation",
		"deleted":  true,
		"relation": map[string]any{
			"id":           deletedRel.ID,
			"subject_id":   deletedRel.SubjectID,
			"subject_name": entityNames[deletedRel.SubjectID],
			"predicate":    deletedRel.Predicate,
			"object_id":    deletedRel.ObjectID,
			"object_name":  entityNames[deletedRel.ObjectID],
			"revision":     deletedRel.Revision,
		},
	}, nil
}

func (w AgentNovelWorkspace) worldviewCheckFacts(ctx context.Context, sc agentdomain.NovelToolScope, args novelWorldviewArgs) (map[string]any, error) {
	_, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	worldRev := args.ExpectedWorldRevision
	if worldRev <= 0 {
		rev, err := w.Worldview.GetWorldRevision(ctx, sp, sc.NovelID)
		if err != nil {
			return nil, err
		}
		worldRev = rev.Revision
	}
	proposals := make([]worlddomain.FactProposal, len(args.FactProposals))
	copy(proposals, args.FactProposals)
	var cachedEntities []worlddomain.Entity
	for i := range proposals {
		if proposals[i].Action == "" {
			proposals[i].Action = "assert"
		}
		if proposals[i].Resolution == "" {
			proposals[i].Resolution = "none"
		}
		if !scope.ValidID(proposals[i].SubjectID) && strings.TrimSpace(proposals[i].SubjectID) != "" {
			if cachedEntities == nil {
				ctxRes, rErr := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{RecordBudget: 200, TokenBudget: 40000})
				if rErr != nil {
					return nil, rErr
				}
				cachedEntities = ctxRes.Entities
			}
			if matched, ok := findEntityByNameOrID(cachedEntities, "", proposals[i].SubjectID, ""); ok {
				proposals[i].SubjectID = matched.ID
			}
		}
	}
	res, err := w.Worldview.CheckFacts(ctx, sp, sc.NovelID, worlddomain.CheckFacts{
		ExpectedWorldRevision: worldRev,
		FactProposals:         proposals,
	})
	if err != nil {
		return nil, err
	}
	conflicts := make([]any, 0, len(res.Conflicts))
	for _, c := range res.Conflicts {
		conflicts = append(conflicts, c)
	}
	passed := res.Valid
	if len(args.FactStatements) > 0 && len(proposals) == 0 {
		ctxRes, rErr := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{RecordBudget: 250, TokenBudget: 50000})
		if rErr != nil {
			return nil, rErr
		}
		statementConflicts := checkStatementConflicts(ctxRes, args.FactStatements)
		conflicts = append(conflicts, statementConflicts...)
		passed = len(conflicts) == 0
	}
	return map[string]any{
		"ok":             true,
		"novel_id":       sc.NovelID,
		"action":         "check_facts",
		"world_revision": res.WorldRevision,
		"passed":         passed,
		"conflicts":      conflicts,
	}, nil
}

type novelKnowledgeArgs struct {
	Offset           int       `json:"offset"`
	ExpectedRevision int64     `json:"expected_revision"`
	Action           string    `json:"action"`
	Scope            string    `json:"scope"`
	DocID            string    `json:"doc_id"`
	Query            string    `json:"query"`
	Keyword          string    `json:"keyword"`
	Category         string    `json:"category"`
	PinnedOnly       *bool     `json:"pinned_only"`
	Pinned           *bool     `json:"pinned"`
	Title            string    `json:"title"`
	Content          *string   `json:"content"`
	SourceURL        *string   `json:"source_url"`
	Tags             *[]string `json:"tags"`
	Limit            int       `json:"limit"`
	MaxChars         int       `json:"max_chars"`
}

// NovelKnowledge searches, lists, reads, and saves notes in the novel/global knowledge base.
func (w AgentNovelWorkspace) NovelKnowledge(ctx context.Context, sc agentdomain.NovelToolScope, rawArgs json.RawMessage) (map[string]any, error) {
	if w.KnowledgeMedia == nil {
		return nil, errors.New("knowledge media service unavailable")
	}
	var args novelKnowledgeArgs
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, errToolArg("invalid novel_knowledge arguments: %v", err)
		}
	}
	switch strings.TrimSpace(args.Action) {
	case "search":
		return w.knowledgeSearch(ctx, sc, args)
	case "list":
		return w.knowledgeList(ctx, sc, args)
	case "read":
		return w.knowledgeRead(ctx, sc, args)
	case "save_note":
		return w.knowledgeSaveNote(ctx, sc, args)
	default:
		return nil, errToolArg("unsupported novel_knowledge action %q", args.Action)
	}
}

func resolveKnowledgeScopeNovelID(sc agentdomain.NovelToolScope, scopeMode string) (*string, bool, error) {
	mode := strings.TrimSpace(scopeMode)
	if mode == "" {
		mode = "all"
	}
	switch mode {
	case "global":
		return nil, false, nil
	case "novel":
		if !scope.ValidID(sc.NovelID) {
			return nil, false, errors.New("current run is not bound to a novel")
		}
		nid := sc.NovelID
		return &nid, true, nil
	case "all":
		if scope.ValidID(sc.NovelID) {
			nid := sc.NovelID
			return &nid, false, nil
		}
		return nil, false, nil
	default:
		return nil, false, errToolArg("unsupported knowledge scope %q", scopeMode)
	}
}

// NormalizeKnowledgeCategory maps common model-supplied aliases (e.g. "style") onto valid content categories.
func NormalizeKnowledgeCategory(raw, fallback string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	lower := strings.ToLower(trimmed)
	switch lower {
	case contentdomain.KnowledgeCategoryStyleBible,
		contentdomain.KnowledgeCategoryResearch,
		contentdomain.KnowledgeCategoryWorldDoc,
		contentdomain.KnowledgeCategoryGlossary,
		contentdomain.KnowledgeCategoryWebNote:
		return lower
	case "style", "style_guide", "tone", "anchor", "writing_style", "prose", "文风", "风格", "文风圣经":
		return contentdomain.KnowledgeCategoryStyleBible
	case "world", "worldbuilding", "lore", "setting", "settings", "世界观", "设定":
		return contentdomain.KnowledgeCategoryWorldDoc
	case "term", "terms", "lexicon", "dictionary", "术语", "词条":
		return contentdomain.KnowledgeCategoryGlossary
	case "reference", "material", "study", "考据", "资料":
		return contentdomain.KnowledgeCategoryResearch
	case "note", "notes", "web", "memo", "笔记":
		return contentdomain.KnowledgeCategoryWebNote
	default:
		return trimmed
	}
}

func (w AgentNovelWorkspace) knowledgeSearch(ctx context.Context, sc agentdomain.NovelToolScope, args novelKnowledgeArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	novelPtr, onlyNovel, err := resolveKnowledgeScopeNovelID(sc, args.Scope)
	if err != nil {
		if strings.TrimSpace(args.Scope) == "novel" && !scope.ValidID(sc.NovelID) {
			return unboundNovelResult("search", map[string]any{"scope": "novel", "hits": []map[string]any{}}), nil
		}
		return nil, err
	}
	query := firstNonEmpty(args.Query, args.Keyword)
	if query == "" {
		return nil, errToolArg("query is required for knowledge search")
	}
	pinnedOnly := false
	if args.PinnedOnly != nil {
		pinnedOnly = *args.PinnedOnly
	} else if args.Pinned != nil {
		pinnedOnly = *args.Pinned
	}
	res, err := w.KnowledgeMedia.SearchKnowledge(ctx, ip, contentdomain.KnowledgeSearchRequest{
		NovelID:    novelPtr,
		OnlyNovel:  onlyNovel,
		Query:      query,
		Category:   NormalizeKnowledgeCategory(args.Category, ""),
		PinnedOnly: pinnedOnly,
		Limit:      clampLimitAdapter(args.Limit, 8, 30),
	})
	if err != nil {
		return nil, err
	}
	hits := make([]map[string]any, 0, len(res.Hits))
	for _, h := range res.Hits {
		hits = append(hits, map[string]any{
			"doc_id":      h.DocID,
			"revision":    h.Revision,
			"novel_id":    h.NovelID,
			"category":    h.Category,
			"title":       h.Title,
			"pinned":      h.Pinned,
			"chunk_index": h.ChunkIndex,
			"snippet":     h.Snippet,
			"score":       h.Score,
			"source":      h.Source,
		})
	}
	out := map[string]any{
		"ok":     true,
		"action": "search",
		"scope":  firstNonEmpty(args.Scope, "all"),
		"hits":   hits,
	}
	if novelPtr != nil {
		out["novel_id"] = *novelPtr
	}
	return out, nil
}

func (w AgentNovelWorkspace) knowledgeList(ctx context.Context, sc agentdomain.NovelToolScope, args novelKnowledgeArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	novelPtr, onlyNovel, err := resolveKnowledgeScopeNovelID(sc, args.Scope)
	if err != nil {
		if strings.TrimSpace(args.Scope) == "novel" && !scope.ValidID(sc.NovelID) {
			return unboundNovelResult("list", map[string]any{"scope": "novel", "docs": []map[string]any{}}), nil
		}
		return nil, err
	}
	pinned := args.PinnedOnly
	if pinned == nil {
		pinned = args.Pinned
	}
	page, err := w.KnowledgeMedia.ListKnowledgeDocs(
		ctx,
		ip,
		novelPtr,
		onlyNovel,
		NormalizeKnowledgeCategory(args.Category, ""),
		pinned,
		firstNonEmpty(args.Keyword, args.Query),
		clampLimitAdapter(args.Limit, 20, 100),
	)
	if err != nil {
		return nil, err
	}
	docs := make([]map[string]any, 0, len(page.Items))
	for _, d := range page.Items {
		docs = append(docs, map[string]any{
			"id":         d.ID,
			"novel_id":   d.NovelID,
			"category":   d.Category,
			"title":      d.Title,
			"tags":       d.Tags,
			"pinned":     d.Pinned,
			"source_url": d.SourceURL,
			"revision":   d.Revision,
		})
	}
	out := map[string]any{
		"ok":     true,
		"action": "list",
		"scope":  firstNonEmpty(args.Scope, "all"),
		"docs":   docs,
	}
	if novelPtr != nil {
		out["novel_id"] = *novelPtr
	}
	return out, nil
}

func (w AgentNovelWorkspace) knowledgeRead(ctx context.Context, sc agentdomain.NovelToolScope, args novelKnowledgeArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	docID := strings.TrimSpace(args.DocID)
	if !scope.ValidID(docID) {
		return nil, errToolArg("valid doc_id is required")
	}
	novel, onlyNovel, err := resolveKnowledgeScopeNovelID(sc, args.Scope)
	if err != nil {
		return nil, err
	}
	doc, err := w.KnowledgeMedia.GetKnowledgeDoc(ctx, ip, docID, &contentdomain.KnowledgeScope{NovelID: novel, OnlyNovel: onlyNovel})
	if err != nil {
		return nil, err
	}
	if args.Offset < 0 || (args.Offset > 0 && args.ExpectedRevision == 0) {
		return nil, errToolArg("set expected_revision from the first knowledge page before continuing")
	}
	if args.ExpectedRevision != 0 && args.ExpectedRevision != doc.Revision {
		return nil, agentdomain.ErrVersionConflict(map[string]any{"current_revision": doc.Revision})
	}
	runes := []rune(doc.Content)
	if args.Offset > len(runes) {
		return nil, errToolArg("knowledge offset exceeds content length")
	}
	end := min(len(runes), args.Offset+clampLimitAdapter(args.MaxChars, 2000, 8000))
	content := string(runes[args.Offset:end])
	var nextOffset *int
	if end < len(runes) {
		nextOffset = &end
	}
	out := map[string]any{
		"ok":     true,
		"action": "read",
		"doc_id": doc.ID,
		"doc": map[string]any{
			"id":           doc.ID,
			"novel_id":     doc.NovelID,
			"category":     doc.Category,
			"title":        doc.Title,
			"content":      content,
			"truncated":    nextOffset != nil,
			"offset":       args.Offset,
			"next_offset":  nextOffset,
			"total_chars":  len(runes),
			"content_hash": agentdomain.ContentDigest(doc.Content),
			"source_url":   doc.SourceURL,
			"tags":         doc.Tags,
			"pinned":       doc.Pinned,
			"revision":     doc.Revision,
		},
	}
	if doc.NovelID != nil {
		out["novel_id"] = *doc.NovelID
	}
	return out, nil
}

func (w AgentNovelWorkspace) knowledgeSaveNote(ctx context.Context, sc agentdomain.NovelToolScope, args novelKnowledgeArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	novelPtr, onlyNovel, err := resolveKnowledgeScopeNovelID(sc, args.Scope)
	if err != nil {
		return nil, err
	}
	if docID := strings.TrimSpace(args.DocID); docID != "" {
		access := &contentdomain.KnowledgeScope{NovelID: novelPtr, OnlyNovel: onlyNovel}
		cur, err := w.KnowledgeMedia.GetKnowledgeDoc(ctx, ip, docID, access)
		if err != nil {
			return nil, err
		}
		source, err := seenWorkspaceSource(sc, "content", "knowledge_doc", docID, cur.Revision, agentdomain.ContentDigest(cur.Content))
		if err != nil {
			return nil, err
		}
		if args.ExpectedRevision != 0 && args.ExpectedRevision != source.SourceRevision {
			return nil, agentdomain.ErrVersionConflict(map[string]any{"current_revision": cur.Revision})
		}
		tags := cur.Tags
		if args.Tags != nil {
			tags = *args.Tags
		}
		pinned := cur.Pinned
		if args.Pinned != nil {
			pinned = *args.Pinned
		}
		content := cur.Content
		if args.Content != nil {
			content = *args.Content
		}
		sourceURL := cur.SourceURL
		if args.SourceURL != nil {
			sourceURL = *args.SourceURL
		}
		updated, err := w.KnowledgeMedia.UpdateKnowledgeDoc(ctx, ip, docID, contentdomain.UpdateKnowledgeDoc{
			ExpectedRevision: source.SourceRevision,
			Category:         NormalizeKnowledgeCategory(args.Category, cur.Category),
			Title:            firstNonEmpty(args.Title, cur.Title),
			Content:          content,
			SourceURL:        sourceURL,
			Tags:             tags,
			Pinned:           pinned,
		}, access)
		if err != nil {
			return nil, err
		}
		out := map[string]any{
			"ok":     true,
			"action": "save_note",
			"doc_id": updated.ID,
			"doc": map[string]any{
				"id":           updated.ID,
				"novel_id":     updated.NovelID,
				"category":     updated.Category,
				"title":        updated.Title,
				"pinned":       updated.Pinned,
				"revision":     updated.Revision,
				"content_hash": agentdomain.ContentDigest(updated.Content),
			},
		}
		if updated.NovelID != nil {
			out["novel_id"] = *updated.NovelID
			out["scope"] = "novel"
		} else {
			out["scope"] = "global"
		}
		return out, nil
	}
	var tags []string
	if args.Tags != nil {
		tags = *args.Tags
	}
	pinned := false
	if args.Pinned != nil {
		pinned = *args.Pinned
	}
	created, err := w.KnowledgeMedia.CreateKnowledgeDoc(ctx, ip, contentdomain.CreateKnowledgeDoc{
		NovelID:   novelPtr,
		Category:  NormalizeKnowledgeCategory(args.Category, contentdomain.KnowledgeCategoryWebNote),
		Title:     strings.TrimSpace(args.Title),
		Content:   derefOptionalString(args.Content, ""),
		SourceURL: derefOptionalString(args.SourceURL, ""),
		Tags:      tags,
		Pinned:    pinned,
	})
	if err != nil {
		return nil, err
	}
	out := map[string]any{
		"ok":     true,
		"action": "save_note",
		"doc_id": created.ID,
		"doc": map[string]any{
			"id":           created.ID,
			"novel_id":     created.NovelID,
			"category":     created.Category,
			"title":        created.Title,
			"pinned":       created.Pinned,
			"revision":     created.Revision,
			"content_hash": agentdomain.ContentDigest(created.Content),
		},
	}
	if created.NovelID != nil {
		out["novel_id"] = *created.NovelID
		out["scope"] = "novel"
	} else {
		out["scope"] = "global"
	}
	return out, nil
}

type novelGenerateImageArgs struct {
	Kind           string `json:"kind"`
	Prompt         string `json:"prompt"`
	NegativePrompt string `json:"negative_prompt"`
	AspectRatio    string `json:"aspect_ratio"`
	Style          string `json:"style"`
	Caption        string `json:"caption"`
	ChapterID      string `json:"chapter_id"`
	EntityID       string `json:"entity_id"`
	EntityName     string `json:"entity_name"`
}

// NovelGenerateImage generates visual assets via the tenant-configured DB image model and links covers/portraits.
func (w AgentNovelWorkspace) NovelGenerateImage(ctx context.Context, sc agentdomain.NovelToolScope, rawArgs json.RawMessage) (map[string]any, error) {
	ip, sp, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	if w.LLM == nil || w.Catalog == nil {
		return nil, errors.New("image generation service unavailable")
	}
	if w.Files == nil || w.KnowledgeMedia == nil {
		return nil, errors.New("file storage or media repository unavailable")
	}
	var args novelGenerateImageArgs
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, errToolArg("invalid novel_generate_image arguments: %v", err)
		}
	}
	kind := firstNonEmpty(args.Kind, contentdomain.MediaKindIllustration)
	if err := contentdomain.ValidateMediaKind(kind); err != nil {
		return nil, errToolArg("invalid image kind %q", kind)
	}
	prompt := strings.TrimSpace(args.Prompt)
	if prompt == "" {
		return nil, errToolArg("prompt is required for image generation")
	}
	var chapterPtr *string
	if cid := strings.TrimSpace(args.ChapterID); cid != "" {
		if !scope.ValidID(cid) {
			return nil, errToolArg("invalid chapter_id")
		}
		chapterPtr = &cid
	}
	entityKind := "character"
	var entityPtr *string
	if eid := strings.TrimSpace(args.EntityID); eid != "" {
		if !scope.ValidID(eid) {
			return nil, errToolArg("invalid entity_id")
		}
		entityPtr = &eid
	} else if ename := strings.TrimSpace(args.EntityName); ename != "" && w.Worldview != nil {
		ctxRes, rErr := w.Worldview.ReadContext(ctx, sp, sc.NovelID, worldapp.ContextRequest{RecordBudget: 200, TokenBudget: 40000})
		if rErr != nil {
			return nil, rErr
		}
		if matched, ok := findEntityByNameOrID(ctxRes.Entities, "", ename, ""); ok {
			id := matched.ID
			entityPtr = &id
			entityKind = matched.Kind
		}
	}

	modelID, modelName, policyVersionID, err := w.resolveImageModel(ctx, sc.TenantID)
	if err != nil {
		return nil, err
	}
	callCtx := ctx
	if uid := strings.TrimSpace(sc.OwnerUserID); uid != "" {
		callCtx = llmdomain.WithGatewayActorUserID(callCtx, uid)
	}
	imgKey := fmt.Sprintf("novel-img/%s", uuid.NewSHA1(uuid.NameSpaceOID, append([]byte(sc.RunID+"|"+kind+"|"), rawArgs...)).String())
	resp, err := w.LLM.GenerateImage(callCtx, llmdomain.ImageGenerationRequest{
		TenantID:        sc.TenantID,
		ModelID:         modelID,
		PolicyVersionID: policyVersionID,
		ExecutionKey:    imgKey,
		TaskKey:         "novel_image",
		Model:           modelName,
		Prompt:          prompt,
		NegativePrompt:  strings.TrimSpace(args.NegativePrompt),
		AspectRatio:     strings.TrimSpace(args.AspectRatio),
		Style:           strings.TrimSpace(args.Style),
		N:               1,
		RequestID:       sc.RunID,
	})
	if err != nil {
		return nil, err
	}
	if len(resp.Images) == 0 {
		return nil, errors.New("image model returned no image output")
	}
	fileID, err := w.persistGeneratedImage(ctx, ip, sc.NovelID, kind, resp.Images[0])
	if err != nil {
		return nil, err
	}

	promptStored, _ := truncateRunesAdapter(prompt, 4000)
	captionStored, _ := truncateRunesAdapter(strings.TrimSpace(args.Caption), 500)
	modelStored, _ := truncateRunesAdapter(modelName, 120)
	asset, err := w.KnowledgeMedia.CreateMedia(ctx, ip, contentdomain.CreateMediaAsset{
		NovelID:   sc.NovelID,
		ChapterID: chapterPtr,
		EntityID:  entityPtr,
		Kind:      kind,
		FileID:    fileID,
		Prompt:    promptStored,
		Caption:   captionStored,
		ModelUsed: modelStored,
	})
	if err != nil {
		return nil, err
	}

	coverUpdated := false
	portraitUpdated := false
	if kind == contentdomain.MediaKindCover && w.Content != nil {
		coverPrompt, _ := truncateRunesAdapter(prompt, 2000)
		if _, err := w.Content.SetNovelCover(ctx, newContentCommand(ctx, ip, sc), sc.NovelID, fileID, coverPrompt); err != nil {
			return nil, err
		}
		coverUpdated = true
	}
	if kind == contentdomain.MediaKindCharacterPortrait && entityPtr != nil && w.Worldview != nil {
		if _, err := w.Worldview.SetEntityPortrait(ctx, sp, entityKind, *entityPtr, fileID); err != nil {
			return nil, err
		}
		portraitUpdated = true
	}

	msg := "image generated and stored"
	if coverUpdated {
		msg = "cover image generated, stored, and linked to novel"
	} else if portraitUpdated {
		msg = "character portrait generated, stored, and linked to entity"
	}
	return map[string]any{
		"ok":         true,
		"kind":       asset.Kind,
		"novel_id":   sc.NovelID,
		"asset_id":   asset.ID,
		"file_id":    asset.FileID,
		"url":        "/v1/platform/files/" + asset.FileID + "/download",
		"model_used": asset.ModelUsed,
		"prompt":     asset.Prompt,
		"message":    msg,
	}, nil
}

func (w AgentNovelWorkspace) resolveImageModel(ctx context.Context, tenantID string) (modelID, modelName, policyVersionID string, err error) {
	policy, pErr := w.Catalog.CurrentPolicySnapshot(ctx, tenantID, "novel_image")
	if pErr == nil {
		return policy.ModelID, policy.ModelName, policy.VersionID, nil
	}
	if !errors.Is(pErr, llmdomain.ErrNotFound) {
		return "", "", "", pErr
	}
	model, mErr := w.Catalog.ResolveFirstEnabledModelByType(ctx, tenantID, string(llmdomain.ModelTypeImage))
	if mErr != nil {
		if errors.Is(mErr, llmdomain.ErrNotFound) {
			return "", "", "", errors.New("no enabled image model is configured; please configure an image model or novel_image policy in Admin")
		}
		return "", "", "", mErr
	}
	return model.ID, model.Name, "", nil
}

func (w AgentNovelWorkspace) persistGeneratedImage(ctx context.Context, ip identity.Principal, novelID, kind string, img llmdomain.GeneratedImage) (string, error) {
	if scope.ValidID(strings.TrimSpace(img.FileID)) {
		return strings.TrimSpace(img.FileID), nil
	}
	rawEncoded := strings.TrimSpace(img.B64JSON)
	mimeHint := strings.TrimSpace(img.MimeType)
	if rawEncoded == "" && strings.HasPrefix(strings.TrimSpace(img.URL), "data:") {
		rawEncoded = strings.TrimSpace(img.URL)
	}
	if rawEncoded == "" {
		return "", errors.New("generated image did not return a stored file_id or base64 payload")
	}
	if strings.HasPrefix(rawEncoded, "data:") {
		if comma := strings.IndexByte(rawEncoded, ','); comma > 0 {
			header := rawEncoded[len("data:"):comma]
			if semi := strings.IndexByte(header, ';'); semi > 0 && mimeHint == "" {
				mimeHint = strings.TrimSpace(header[:semi])
			}
			rawEncoded = rawEncoded[comma+1:]
		}
	}
	imgBytes, err := base64.StdEncoding.DecodeString(rawEncoded)
	if err != nil {
		imgBytes, err = base64.RawStdEncoding.DecodeString(rawEncoded)
		if err != nil {
			return "", fmt.Errorf("failed to decode generated image base64: %w", err)
		}
	}
	ext, mimeType := detectImageFormat(imgBytes, mimeHint)
	filename := fmt.Sprintf("%s-%s%s", kind, uuid.NewString()[:8], ext)
	prepared, err := files.PrepareOutput(bytes.NewReader(imgBytes), filename, mimeType, "llm_image", &novelID)
	if err != nil {
		return "", err
	}
	desc, err := w.Files.Put(ctx, ip, prepared)
	if err != nil {
		return "", err
	}
	return desc.ID, nil
}

func detectImageFormat(data []byte, hint string) (ext, mimeType string) {
	switch {
	case bytes.HasPrefix(data, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		return ".png", "image/png"
	case len(data) >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff:
		return ".jpg", "image/jpeg"
	case len(data) >= 12 && bytes.Equal(data[0:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")):
		return ".webp", "image/webp"
	case bytes.HasPrefix(data, []byte("GIF87a")) || bytes.HasPrefix(data, []byte("GIF89a")):
		return ".gif", "image/gif"
	case bytes.Contains(data, []byte("<svg")):
		return ".svg", "image/svg+xml"
	}
	detected := http.DetectContentType(data)
	if strings.HasPrefix(hint, "image/") {
		detected = hint
	}
	switch detected {
	case "image/jpeg", "image/jpg":
		return ".jpg", "image/jpeg"
	case "image/webp":
		return ".webp", "image/webp"
	case "image/gif":
		return ".gif", "image/gif"
	case "image/svg+xml":
		return ".svg", "image/svg+xml"
	default:
		return ".png", "image/png"
	}
}

func (w AgentNovelWorkspace) resolveOptionalEntityID(ctx context.Context, sp scope.Principal, novelID string, explicitID *string, name string) (*string, error) {
	if explicitID != nil && strings.TrimSpace(*explicitID) != "" {
		id := strings.TrimSpace(*explicitID)
		return &id, nil
	}
	trimmedName := strings.TrimSpace(name)
	if trimmedName == "" || w.Worldview == nil {
		return nil, nil
	}
	res, err := w.Worldview.ReadContext(ctx, sp, novelID, worldapp.ContextRequest{RecordBudget: 200, TokenBudget: 40000})
	if err != nil {
		return nil, err
	}
	matched, ok := findEntityByNameOrID(res.Entities, "", trimmedName, "")
	if !ok {
		return nil, fmt.Errorf("worldview entity %q not found", trimmedName)
	}
	id := matched.ID
	return &id, nil
}

func findEntityByNameOrID(entities []worlddomain.Entity, id, name, wantKind string) (worlddomain.Entity, bool) {
	trimmedID := strings.TrimSpace(id)
	if trimmedID != "" {
		for _, e := range entities {
			if e.DeletedAt == nil && e.ID == trimmedID && (wantKind == "" || e.Kind == wantKind) {
				return e, true
			}
		}
	}
	trimmedName := strings.TrimSpace(name)
	if trimmedName == "" {
		return worlddomain.Entity{}, false
	}
	for _, e := range entities {
		if e.DeletedAt != nil || (wantKind != "" && e.Kind != wantKind) {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(e.Name), trimmedName) {
			return e, true
		}
		for _, alias := range e.Aliases {
			if strings.EqualFold(strings.TrimSpace(alias), trimmedName) {
				return e, true
			}
		}
	}
	return worlddomain.Entity{}, false
}

func entityMatchesKeyword(e worlddomain.Entity, kw string) bool {
	if strings.Contains(strings.ToLower(e.Name), kw) ||
		strings.Contains(strings.ToLower(e.Description), kw) ||
		strings.Contains(strings.ToLower(e.Kind), kw) ||
		strings.Contains(strings.ToLower(e.RoleType), kw) ||
		strings.Contains(strings.ToLower(e.Category), kw) {
		return true
	}
	for _, alias := range e.Aliases {
		if strings.Contains(strings.ToLower(alias), kw) {
			return true
		}
	}
	return false
}

func factValueString(val *worlddomain.FactValue) string {
	if val == nil {
		return ""
	}
	if val.TextValue != nil {
		return *val.TextValue
	}
	if val.NumberValue != nil {
		return fmt.Sprintf("%d", *val.NumberValue)
	}
	if val.BooleanValue != nil {
		return fmt.Sprintf("%t", *val.BooleanValue)
	}
	if val.EntityID != nil {
		return *val.EntityID
	}
	return ""
}

func outlineNodeMap(n outlinedomain.Node) map[string]any {
	return map[string]any{
		"id":        n.ID,
		"parent_id": n.ParentID,
		"level":     n.Level,
		"target_id": n.TargetID,
		"title":     n.Title,
		"summary":   n.Summary,
		"position":  n.Position,
		"status":    n.Status,
		"revision":  n.Revision,
	}
}

func outlineBeatMap(b outlinedomain.Beat) map[string]any {
	return map[string]any{
		"id":             b.ID,
		"node_id":        b.NodeID,
		"title":          b.Title,
		"description":    b.Description,
		"beat_type":      b.BeatType,
		"hook_type":      b.HookType,
		"tension":        b.Tension,
		"expected_words": b.ExpectedWords,
		"position":       b.Position,
		"status":         b.Status,
		"revision":       b.Revision,
	}
}

func outlineSceneMap(s outlinedomain.Scene) map[string]any {
	return map[string]any{
		"id":                 s.ID,
		"node_id":            s.NodeID,
		"title":              s.Title,
		"summary":            s.Summary,
		"pov_entity_id":      s.PovEntityID,
		"location_entity_id": s.LocationEntityID,
		"position":           s.Position,
		"status":             s.Status,
		"revision":           s.Revision,
	}
}

func outlineClueMap(c outlinedomain.Clue) map[string]any {
	return map[string]any{
		"id":                     c.ID,
		"title":                  c.Title,
		"description":            c.Description,
		"summary":                c.Description,
		"status":                 c.Status,
		"planted_node_id":        c.PlantedNodeID,
		"planned_reveal_node_id": c.PlannedRevealNodeID,
		"last_node_id":           c.LastNodeID,
		"revision":               c.Revision,
	}
}

func worldviewEntityMap(e worlddomain.Entity) map[string]any {
	out := map[string]any{
		"id":               e.ID,
		"kind":             e.Kind,
		"name":             e.Name,
		"summary":          e.Description,
		"description":      e.Description,
		"status":           e.Status,
		"revision":         e.Revision,
		"portrait_file_id": e.PortraitFileID,
		"profile":          e.Profile,
	}
	if e.Kind == "character" {
		out["aliases"] = e.Aliases
		out["role_type"] = e.RoleType
		out["life_status"] = e.LifeStatus
		out["realm_rank"] = e.RealmRank
	} else {
		out["category"] = e.Category
	}
	return out
}

func worldviewCharacterMap(c worlddomain.Character) map[string]any {
	return map[string]any{
		"id":               c.ID,
		"kind":             "character",
		"name":             c.Name,
		"description":      c.Description,
		"aliases":          c.Aliases,
		"role_type":        c.RoleType,
		"life_status":      c.LifeStatus,
		"realm_rank":       c.RealmRank,
		"status":           c.Status,
		"revision":         c.Revision,
		"portrait_file_id": c.PortraitFileID,
		"profile":          c.Profile,
	}
}

func worldviewLoreMap(l worlddomain.Lore) map[string]any {
	return map[string]any{
		"id":               l.ID,
		"kind":             "lore",
		"title":            l.Title,
		"description":      l.Description,
		"category":         l.Category,
		"status":           l.Status,
		"revision":         l.Revision,
		"portrait_file_id": l.PortraitFileID,
		"profile":          l.Profile,
	}
}

func checkStatementConflicts(res worldapp.ContextResult, statements []string) []any {
	conflicts := make([]any, 0)
	for idx, raw := range statements {
		stmt := strings.TrimSpace(raw)
		if stmt == "" {
			continue
		}
		lower := strings.ToLower(stmt)
		for _, e := range res.Entities {
			if e.Kind != "character" || e.DeletedAt != nil {
				continue
			}
			nameLower := strings.ToLower(strings.TrimSpace(e.Name))
			if nameLower == "" || !strings.Contains(lower, nameLower) {
				continue
			}
			if e.LifeStatus == "dead" && (strings.Contains(lower, "活着") || strings.Contains(lower, "alive") || strings.Contains(lower, "登场") || strings.Contains(lower, "存活")) {
				conflicts = append(conflicts, map[string]any{
					"statement_index": idx,
					"subject_id":      e.ID,
					"fact_key":        "life_status",
					"reason":          fmt.Sprintf("character %q is marked dead in worldview ledger", e.Name),
				})
			}
		}
	}
	return conflicts
}

func normalizeOptionalIDPtr(ptr *string) *string {
	if ptr == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*ptr)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}
