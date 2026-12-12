package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	agentdomain "InkLore/internal/agent/domain"
	contentapp "InkLore/internal/content/application"
	contentdomain "InkLore/internal/content/domain"
	llmapp "InkLore/internal/llm/application"
	outlineapp "InkLore/internal/outline/application"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/files"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/logger"
	"InkLore/internal/platform/response"
	"InkLore/internal/platform/scope"
	worldapp "InkLore/internal/worldview/application"

	"github.com/google/uuid"
)

var _ agentdomain.NovelWorkspacePort = AgentNovelWorkspace{}

func errToolArg(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{agentdomain.ErrToolArgumentsInvalid}, args...)...)
}

// AgentNovelWorkspace exposes authorized read/write novel operations for built-in Agent tools.
type AgentNovelWorkspace struct {
	Content        *contentapp.Service
	KnowledgeMedia *contentapp.KnowledgeMediaService
	Outline        *outlineapp.Service
	Worldview      *worldapp.Service
	LLM            *llmapp.GatewayService
	Catalog        *llmapp.Catalog
	Files          *files.Service
	RunRepo        agentdomain.RunRepository
	WorkspacePrefs agentdomain.CreatorWorkspacePreferenceRepository
}

func validateTenantOwnerScope(sc agentdomain.NovelToolScope) (identity.Principal, scope.Principal, error) {
	if !scope.ValidID(sc.TenantID) || !scope.ValidID(sc.OwnerUserID) {
		return identity.Principal{}, scope.Principal{}, errors.New("missing valid tenant or owner scope for novel tool")
	}
	ip := identity.Principal{
		TenantID:  sc.TenantID,
		UserID:    sc.OwnerUserID,
		SessionID: sc.OwnerSessionID,
		Audience:  "creator",
		Roles:     []string{"creator"},
	}
	sp := scope.Principal{
		TenantID:  sc.TenantID,
		ActorID:   sc.OwnerUserID,
		SessionID: sc.OwnerSessionID,
		Audience:  "creator",
	}
	return ip, sp, nil
}

func validateNovelToolScope(sc agentdomain.NovelToolScope) (identity.Principal, scope.Principal, error) {
	ip, sp, err := validateTenantOwnerScope(sc)
	if err != nil {
		return ip, sp, err
	}
	if !scope.ValidID(sc.NovelID) {
		return identity.Principal{}, scope.Principal{}, errors.New("current run is not bound to a novel")
	}
	return ip, sp, nil
}

func unboundNovelResult(action string, extra ...map[string]any) map[string]any {
	out := map[string]any{
		"ok":       false,
		"action":   action,
		"novel_id": "",
		"message":  "当前运行尚未绑定小说项目，请先调用 novel_project(action=\"create\", title=\"...\") 创建小说项目。",
	}
	for _, m := range extra {
		for k, v := range m {
			out[k] = v
		}
	}
	return out
}

func newContentCommand(ctx context.Context, ip identity.Principal) contentapp.Command {
	requestID, _ := ctx.Value(logger.RequestIDKey).(string)
	if !scope.ValidID(requestID) {
		requestID = uuid.NewString()
	}
	traceID, _ := ctx.Value(logger.TraceIDKey).(string)
	if len(traceID) != 32 {
		traceID = strings.ReplaceAll(uuid.NewString(), "-", "")
	}
	return contentapp.Command{
		Principal: ip,
		Request: idempotency.Request{
			TenantID:  ip.TenantID,
			ActorID:   ip.UserID,
			Key:       uuid.NewString(),
			RequestID: requestID,
			TraceID:   traceID,
		},
	}
}

func decodeContentResult[T any](res idempotency.Result, err error) (T, error) {
	var zero T
	if err != nil {
		return zero, err
	}
	if res.Status >= 400 {
		var errEnv response.ErrorEnvelope
		if json.Unmarshal(res.Body, &errEnv) == nil && errEnv.Code != "" {
			return zero, pe.Contract(res.Status, errEnv.Code, errEnv.Details)
		}
		return zero, fmt.Errorf("content command failed with status %d", res.Status)
	}
	var env struct {
		Code string          `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	if json.Unmarshal(res.Body, &env) == nil && env.Code == "ok" && len(env.Data) > 0 {
		var out T
		if uErr := json.Unmarshal(env.Data, &out); uErr != nil {
			return zero, uErr
		}
		return out, nil
	}
	var out T
	if uErr := json.Unmarshal(res.Body, &out); uErr != nil {
		return zero, uErr
	}
	return out, nil
}

type novelProjectArgs struct {
	Action               string    `json:"action"`
	Title                string    `json:"title"`
	Summary              *string   `json:"summary"`
	Synopsis             *string   `json:"synopsis"`
	Category             string    `json:"category"`
	Genre                string    `json:"genre"`
	TargetWords          *int64    `json:"target_words"`
	TargetCompletionDate *string   `json:"target_completion_date"`
	Logline              *string   `json:"logline"`
	Tags                 *[]string `json:"tags"`
	Tone                 *string   `json:"tone"`
	NarrativePOV         *string   `json:"narrative_pov"`
	TargetAudience       *string   `json:"target_audience"`
	CoverFileID          *string   `json:"cover_file_id"`
	CoverPrompt          *string   `json:"cover_prompt"`
	Status               string    `json:"status"`
	VolumeID             string    `json:"volume_id"`
	VolumeTitle          string    `json:"volume_title"`
	VolumeSummary        *string   `json:"volume_summary"`
}

// NovelProject handles reading, creating (with dynamic Run novel binding), updating novel metadata, and upserting volumes.
func (w AgentNovelWorkspace) NovelProject(ctx context.Context, sc agentdomain.NovelToolScope, rawArgs json.RawMessage) (map[string]any, error) {
	if w.Content == nil {
		return nil, errors.New("content service unavailable")
	}
	var args novelProjectArgs
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, errToolArg("invalid novel_project arguments: %v", err)
		}
	}
	switch strings.TrimSpace(args.Action) {
	case "get":
		return w.novelProjectGet(ctx, sc)
	case "create":
		return w.novelProjectCreate(ctx, sc, args)
	case "update_meta":
		return w.novelProjectUpdateMeta(ctx, sc, args)
	case "upsert_volume":
		return w.novelProjectUpsertVolume(ctx, sc, args)
	default:
		return nil, errToolArg("unsupported novel_project action %q", args.Action)
	}
}

func (w AgentNovelWorkspace) novelProjectGet(ctx context.Context, sc agentdomain.NovelToolScope) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	if !scope.ValidID(sc.NovelID) {
		return unboundNovelResult("get", map[string]any{"volumes": []map[string]any{}}), nil
	}
	novel, err := w.Content.GetNovel(ctx, ip, sc.NovelID)
	if err != nil {
		return nil, err
	}
	vols, err := w.Content.ListVolumes(ctx, ip, sc.NovelID, contentapp.ListQuery{Limit: 100})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": novel.ID,
		"action":   "get",
		"novel":    projectNovelMap(novel),
		"volumes":  projectVolumesSlice(vols.Items),
	}, nil
}

func (w AgentNovelWorkspace) novelProjectCreate(ctx context.Context, sc agentdomain.NovelToolScope, args novelProjectArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	if scope.ValidID(sc.NovelID) {
		existing, getErr := w.Content.GetNovel(ctx, ip, sc.NovelID)
		if getErr == nil {
			return map[string]any{
				"ok":            true,
				"already_bound": true,
				"novel_id":      existing.ID,
				"bound_to_run":  true,
				"novel":         projectNovelMap(existing),
				"message":       "当前运行已绑定作品，无需重复新建；如需补充或修改作品设定，请使用 action=update_meta。",
			}, nil
		}
	}
	title := strings.TrimSpace(args.Title)
	if title == "" {
		return map[string]any{
			"ok":       false,
			"action":   "create",
			"novel_id": "",
			"message":  "创建小说必须提供 title 参数。",
		}, nil
	}
	summary := firstNonEmpty(derefOptionalString(args.Summary, ""), derefOptionalString(args.Synopsis, ""))
	category := firstNonEmpty(args.Category, args.Genre)
	var targetWords int64
	if args.TargetWords != nil {
		targetWords = *args.TargetWords
	}
	req := contentdomain.CreateNovel{
		Title:                title,
		Summary:              summary,
		Category:             category,
		TargetWords:          targetWords,
		TargetCompletionDate: nonEmptyStringPtr(args.TargetCompletionDate),
		Logline:              derefOptionalString(args.Logline, ""),
		Tone:                 derefOptionalString(args.Tone, ""),
		NarrativePOV:         derefOptionalString(args.NarrativePOV, ""),
		TargetAudience:       derefOptionalString(args.TargetAudience, ""),
		CoverFileID:          nonEmptyStringPtr(args.CoverFileID),
		CoverPrompt:          derefOptionalString(args.CoverPrompt, ""),
	}
	if args.Tags != nil {
		req.Tags = *args.Tags
	}
	res, err := w.Content.CreateNovel(ctx, newContentCommand(ctx, ip), req)
	novel, err := decodeContentResult[contentdomain.Novel](res, err)
	if err != nil {
		return nil, err
	}
	boundToRun := false
	if w.RunRepo != nil && scope.ValidID(sc.RunID) {
		if err := w.RunRepo.BindRunNovel(ctx, sc.TenantID, sc.RunID, novel.ID); err != nil {
			return nil, fmt.Errorf("novel created (%s) but failed to bind to run: %w", novel.ID, err)
		}
		boundToRun = true
	}
	return map[string]any{
		"ok":           true,
		"novel_id":     novel.ID,
		"action":       "create",
		"bound_to_run": boundToRun,
		"novel":        projectNovelMap(novel),
	}, nil
}

func (w AgentNovelWorkspace) novelProjectUpdateMeta(ctx context.Context, sc agentdomain.NovelToolScope, args novelProjectArgs) (map[string]any, error) {
	ip, _, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	cur, err := w.Content.GetNovel(ctx, ip, sc.NovelID)
	if err != nil {
		return nil, err
	}
	summary := cur.Summary
	if s := nonEmptyStringPtr(args.Summary); s != nil {
		summary = *s
	} else if s := nonEmptyStringPtr(args.Synopsis); s != nil {
		summary = *s
	}
	targetWords := cur.TargetWords
	if args.TargetWords != nil {
		targetWords = *args.TargetWords
	}
	targetDate := cur.TargetCompletionDate
	if td := nonEmptyStringPtr(args.TargetCompletionDate); td != nil {
		targetDate = td
	}
	req := contentdomain.UpdateNovel{
		ExpectedRevision:     cur.Revision,
		Title:                firstNonEmpty(args.Title, cur.Title),
		Summary:              summary,
		Category:             firstNonEmpty(args.Category, args.Genre, cur.Category),
		TargetWords:          targetWords,
		TargetCompletionDate: targetDate,
		Logline:              nonEmptyStringPtr(args.Logline),
		Tags:                 args.Tags,
		Tone:                 nonEmptyStringPtr(args.Tone),
		NarrativePOV:         nonEmptyStringPtr(args.NarrativePOV),
		TargetAudience:       nonEmptyStringPtr(args.TargetAudience),
		CoverFileID:          nonEmptyStringPtr(args.CoverFileID),
		CoverPrompt:          nonEmptyStringPtr(args.CoverPrompt),
	}
	res, err := w.Content.UpdateNovel(ctx, newContentCommand(ctx, ip), sc.NovelID, req)
	updated, err := decodeContentResult[contentdomain.Novel](res, err)
	if err != nil {
		return nil, err
	}
	desiredStatus := strings.TrimSpace(args.Status)
	if desiredStatus != "" && desiredStatus != updated.Status {
		revCmd := contentdomain.RevisionCommand{ExpectedRevision: updated.Revision}
		switch {
		case desiredStatus == "archived" && updated.Status == "active":
			res, err = w.Content.ArchiveNovel(ctx, newContentCommand(ctx, ip), sc.NovelID, revCmd)
			updated, err = decodeContentResult[contentdomain.Novel](res, err)
			if err != nil {
				return nil, err
			}
		case desiredStatus == "active" && updated.Status == "archived":
			res, err = w.Content.RestoreNovel(ctx, newContentCommand(ctx, ip), sc.NovelID, revCmd)
			updated, err = decodeContentResult[contentdomain.Novel](res, err)
			if err != nil {
				return nil, err
			}
		}
	}
	return map[string]any{
		"ok":       true,
		"novel_id": updated.ID,
		"action":   "update_meta",
		"novel":    projectNovelMap(updated),
	}, nil
}

func (w AgentNovelWorkspace) novelProjectUpsertVolume(ctx context.Context, sc agentdomain.NovelToolScope, args novelProjectArgs) (map[string]any, error) {
	ip, _, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	vid := strings.TrimSpace(args.VolumeID)
	title := firstNonEmpty(args.VolumeTitle, args.Title)
	var summaryPtr *string
	if args.VolumeSummary != nil {
		summaryPtr = args.VolumeSummary
	} else if args.Summary != nil {
		summaryPtr = args.Summary
	} else if args.Synopsis != nil {
		summaryPtr = args.Synopsis
	}
	if vid != "" {
		cur, err := w.Content.GetVolume(ctx, ip, vid)
		if err != nil || cur.NovelID != sc.NovelID {
			return nil, errToolArg("volume not found in current novel")
		}
		summary := cur.Summary
		if summaryPtr != nil {
			summary = *summaryPtr
		}
		res, err := w.Content.UpdateVolume(ctx, newContentCommand(ctx, ip), vid, contentdomain.UpdateVolume{
			ExpectedRevision: cur.Revision,
			Title:            firstNonEmpty(title, cur.Title),
			Summary:          summary,
		})
		vol, err := decodeContentResult[contentdomain.Volume](res, err)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"ok":       true,
			"novel_id": sc.NovelID,
			"action":   "upsert_volume",
			"volume":   projectVolumeMap(vol),
		}, nil
	}
	if title == "" {
		return nil, errToolArg("title or volume_title is required to create a volume")
	}
	res, err := w.Content.CreateVolume(ctx, newContentCommand(ctx, ip), sc.NovelID, contentdomain.CreateVolume{
		Title:   title,
		Summary: derefOptionalString(summaryPtr, ""),
	})
	vol, err := decodeContentResult[contentdomain.Volume](res, err)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "upsert_volume",
		"volume":   projectVolumeMap(vol),
	}, nil
}

type novelChaptersArgs struct {
	Action         string  `json:"action"`
	Query          string  `json:"query"`
	ChapterID      string  `json:"chapter_id"`
	VolumeID       string  `json:"volume_id"`
	Title          string  `json:"title"`
	Content        *string `json:"content"`
	OutlineSummary *string `json:"outline_summary"`
	ChapterSummary *string `json:"chapter_summary"`
	StoryTime      *string `json:"story_time"`
	MaxChars       int     `json:"max_chars"`
	Limit          int     `json:"limit"`
}

// NovelChapters handles listing, searching, reading, creating, and saving agent drafts for chapters.
func (w AgentNovelWorkspace) NovelChapters(ctx context.Context, sc agentdomain.NovelToolScope, rawArgs json.RawMessage) (map[string]any, error) {
	if w.Content == nil {
		return nil, errors.New("content service unavailable")
	}
	var args novelChaptersArgs
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, errToolArg("invalid novel_chapters arguments: %v", err)
		}
	}
	switch strings.TrimSpace(args.Action) {
	case "list":
		return w.novelChaptersList(ctx, sc, args)
	case "search":
		return w.novelChaptersSearch(ctx, sc, args)
	case "read":
		return w.novelChaptersRead(ctx, sc, args)
	case "create":
		return w.novelChaptersCreate(ctx, sc, args)
	case "write_draft":
		return w.novelChaptersWriteDraft(ctx, sc, args)
	default:
		return nil, errToolArg("unsupported novel_chapters action %q", args.Action)
	}
}

func (w AgentNovelWorkspace) novelChaptersList(ctx context.Context, sc agentdomain.NovelToolScope, args novelChaptersArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	if !scope.ValidID(sc.NovelID) {
		return unboundNovelResult("list", map[string]any{"mode": "list", "chapters": []map[string]any{}}), nil
	}
	limit := clampLimitAdapter(args.Limit, 50, 100)
	page, err := w.Content.ListChapters(ctx, ip, sc.NovelID, contentapp.ListQuery{Limit: limit})
	if err != nil {
		return nil, err
	}
	chapters := make([]map[string]any, 0, len(page.Items))
	for _, ch := range page.Items {
		chapters = append(chapters, map[string]any{
			"id":              ch.ID,
			"volume_id":       ch.VolumeID,
			"title":           ch.Title,
			"ordinal":         ch.Position + 1,
			"word_count":      ch.WordCount,
			"status":          ch.Status,
			"revision":        ch.Revision,
			"outline_summary": ch.OutlineSummary,
			"chapter_summary": ch.ChapterSummary,
			"story_time":      ch.StoryTime,
		})
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "list",
		"mode":     "list",
		"chapters": chapters,
	}, nil
}

func (w AgentNovelWorkspace) novelChaptersSearch(ctx context.Context, sc agentdomain.NovelToolScope, args novelChaptersArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	if !scope.ValidID(sc.NovelID) {
		return unboundNovelResult("search", map[string]any{"mode": "search", "hits": []map[string]any{}}), nil
	}
	q := strings.TrimSpace(args.Query)
	if q == "" {
		return nil, errToolArg("query is required for chapter search")
	}
	limit := clampLimitAdapter(args.Limit, 10, 50)
	page, err := w.Content.Search(ctx, ip, sc.NovelID, q, contentapp.ListQuery{Limit: limit})
	if err != nil {
		return nil, err
	}
	hits := make([]map[string]any, 0, len(page.Items))
	for _, item := range page.Items {
		hits = append(hits, map[string]any{
			"chapter_id":       item.ChapterID,
			"version_id":       item.VersionID,
			"chapter_revision": item.ChapterRevision,
			"title":            item.Title,
			"snippet":          item.Snippet,
		})
	}
	return map[string]any{
		"ok":       true,
		"novel_id": sc.NovelID,
		"action":   "search",
		"mode":     "search",
		"hits":     hits,
	}, nil
}

// resolveNovelChapterID resolves a chapter UUID directly or falls back to matching by chapter title within the novel.
func (w AgentNovelWorkspace) resolveNovelChapterID(
	ctx context.Context,
	ip identity.Principal,
	novelID, rawChapterID, titleHint string,
	allowSubstring bool,
) (string, error) {
	cid := strings.TrimSpace(rawChapterID)
	if scope.ValidID(cid) {
		return cid, nil
	}
	lookup := strings.TrimSpace(titleHint)
	if lookup == "" {
		lookup = cid
	}
	if lookup != "" && scope.ValidID(novelID) {
		page, err := w.Content.ListChapters(ctx, ip, novelID, contentapp.ListQuery{Limit: 100})
		if err != nil {
			return "", err
		}
		lower := strings.ToLower(lookup)
		for _, ch := range page.Items {
			if strings.EqualFold(strings.TrimSpace(ch.Title), lookup) {
				return ch.ID, nil
			}
		}
		if allowSubstring {
			var matchID string
			matches := 0
			for _, ch := range page.Items {
				if strings.Contains(strings.ToLower(strings.TrimSpace(ch.Title)), lower) {
					matchID = ch.ID
					matches++
				}
			}
			if matches == 1 {
				return matchID, nil
			}
		}
	}
	return "", errToolArg("valid chapter_id is required (pass chapter_id UUID or exact chapter title; call action=list to inspect available chapters)")
}

func (w AgentNovelWorkspace) novelChaptersRead(ctx context.Context, sc agentdomain.NovelToolScope, args novelChaptersArgs) (map[string]any, error) {
	ip, _, err := validateTenantOwnerScope(sc)
	if err != nil {
		return nil, err
	}
	if !scope.ValidID(sc.NovelID) {
		return unboundNovelResult("read", map[string]any{"mode": "read"}), nil
	}
	cid, err := w.resolveNovelChapterID(ctx, ip, sc.NovelID, args.ChapterID, firstNonEmpty(args.Title, args.Query), true)
	if err != nil {
		return nil, err
	}
	body, err := w.Content.GetBody(ctx, ip, cid)
	if err != nil || body.Chapter.NovelID != sc.NovelID {
		return nil, errToolArg("chapter not found in current novel")
	}
	maxChars := clampLimitAdapter(args.MaxChars, 6000, 12000)
	content, truncated := truncateRunesAdapter(body.Body, maxChars)
	minW, targetW, maxW := resolveEffectiveChapterWordLimits(ctx, w.WorkspacePrefs, sc.TenantID, sc.OwnerUserID, sc.NovelID)
	chapterMap := map[string]any{
		"id":                 body.Chapter.ID,
		"volume_id":          body.Chapter.VolumeID,
		"title":              body.Chapter.Title,
		"ordinal":            body.Chapter.Position + 1,
		"word_count":         body.Chapter.WordCount,
		"word_limits":        wordLimitsSummary(body.Chapter.WordCount, minW, targetW, maxW),
		"status":             body.Chapter.Status,
		"revision":           body.Chapter.Revision,
		"current_version_id": body.Chapter.CurrentVersionID,
		"outline_summary":    body.Chapter.OutlineSummary,
		"chapter_summary":    body.Chapter.ChapterSummary,
		"story_time":         body.Chapter.StoryTime,
		"content":            content,
		"truncated":          truncated,
	}
	return map[string]any{
		"ok":         true,
		"novel_id":   sc.NovelID,
		"action":     "read",
		"mode":       "read",
		"chapter_id": body.Chapter.ID,
		"version_id": body.Chapter.CurrentVersionID,
		"revision":   body.Chapter.Revision,
		"chapter":    chapterMap,
	}, nil
}

func (w AgentNovelWorkspace) resolveDefaultVolumeID(ctx context.Context, ip identity.Principal, novelID, requested string) (string, error) {
	if vid := strings.TrimSpace(requested); vid != "" {
		return vid, nil
	}
	vols, err := w.Content.ListVolumes(ctx, ip, novelID, contentapp.ListQuery{Limit: 100})
	if err != nil {
		return "", err
	}
	if len(vols.Items) > 0 {
		chosen := vols.Items[0]
		for _, v := range vols.Items[1:] {
			if v.Position < chosen.Position {
				chosen = v
			}
		}
		return chosen.ID, nil
	}
	res, err := w.Content.CreateVolume(ctx, newContentCommand(ctx, ip), novelID, contentdomain.CreateVolume{
		Title: "第一卷",
	})
	vol, err := decodeContentResult[contentdomain.Volume](res, err)
	if err != nil {
		return "", err
	}
	return vol.ID, nil
}

func (w AgentNovelWorkspace) novelChaptersCreate(ctx context.Context, sc agentdomain.NovelToolScope, args novelChaptersArgs) (map[string]any, error) {
	ip, _, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	title := strings.TrimSpace(args.Title)
	if title == "" {
		return nil, errToolArg("title is required to create a chapter")
	}
	minW, targetW, maxW, err := w.validateChapterContentWordBounds(ctx, sc, args.Content, true)
	if err != nil {
		return nil, err
	}
	volumeID, err := w.resolveDefaultVolumeID(ctx, ip, sc.NovelID, args.VolumeID)
	if err != nil {
		return nil, err
	}
	res, err := w.Content.CreateChapter(ctx, newContentCommand(ctx, ip), sc.NovelID, contentdomain.CreateChapter{
		VolumeID:       volumeID,
		Title:          title,
		OutlineSummary: derefOptionalString(args.OutlineSummary, ""),
		ChapterSummary: derefOptionalString(args.ChapterSummary, ""),
		StoryTime:      derefOptionalString(args.StoryTime, ""),
	})
	ch, err := decodeContentResult[contentdomain.Chapter](res, err)
	if err != nil {
		return nil, err
	}
	if args.Content != nil && strings.TrimSpace(*args.Content) != "" {
		draftRes, dErr := w.Content.SaveAgentDraft(ctx, newContentCommand(ctx, ip), ch.ID, ch.Revision, *args.Content, args.ChapterSummary, args.OutlineSummary, args.StoryTime)
		body, dErr := decodeContentResult[contentdomain.Body](draftRes, dErr)
		if dErr != nil {
			return nil, dErr
		}
		ch = body.Chapter
	}
	chSummary := chapterSummaryMap(ch)
	chSummary["word_limits"] = wordLimitsSummary(ch.WordCount, minW, targetW, maxW)
	return map[string]any{
		"ok":         true,
		"novel_id":   sc.NovelID,
		"action":     "create",
		"chapter_id": ch.ID,
		"version_id": ch.CurrentVersionID,
		"revision":   ch.Revision,
		"chapter":    chSummary,
	}, nil
}

func (w AgentNovelWorkspace) novelChaptersWriteDraft(ctx context.Context, sc agentdomain.NovelToolScope, args novelChaptersArgs) (map[string]any, error) {
	ip, _, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	cid, err := w.resolveNovelChapterID(ctx, ip, sc.NovelID, args.ChapterID, args.Title, false)
	if err != nil {
		return nil, err
	}
	minW, targetW, maxW, err := w.validateChapterContentWordBounds(ctx, sc, args.Content, false)
	if err != nil {
		return nil, err
	}
	cur, err := w.Content.GetChapter(ctx, ip, cid)
	if err != nil || cur.NovelID != sc.NovelID {
		return nil, errToolArg("chapter not found in current novel")
	}
	if args.Content != nil {
		draftRes, err := w.Content.SaveAgentDraft(ctx, newContentCommand(ctx, ip), cur.ID, cur.Revision, *args.Content, args.ChapterSummary, args.OutlineSummary, args.StoryTime)
		body, err := decodeContentResult[contentdomain.Body](draftRes, err)
		if err != nil {
			return nil, err
		}
		cur = body.Chapter
		if title := strings.TrimSpace(args.Title); title != "" && title != cur.Title {
			metaRes, mErr := w.Content.UpdateChapter(ctx, newContentCommand(ctx, ip), cur.ID, contentdomain.UpdateChapter{
				ExpectedRevision: cur.Revision,
				Title:            title,
			})
			updated, mErr := decodeContentResult[contentdomain.Chapter](metaRes, mErr)
			if mErr != nil {
				return nil, mErr
			}
			cur = updated
		}
	} else {
		title := firstNonEmpty(args.Title, cur.Title)
		metaRes, err := w.Content.UpdateChapter(ctx, newContentCommand(ctx, ip), cur.ID, contentdomain.UpdateChapter{
			ExpectedRevision: cur.Revision,
			Title:            title,
			OutlineSummary:   args.OutlineSummary,
			ChapterSummary:   args.ChapterSummary,
			StoryTime:        args.StoryTime,
		})
		updated, err := decodeContentResult[contentdomain.Chapter](metaRes, err)
		if err != nil {
			return nil, err
		}
		cur = updated
	}
	chSummary := chapterSummaryMap(cur)
	chSummary["word_limits"] = wordLimitsSummary(cur.WordCount, minW, targetW, maxW)
	return map[string]any{
		"ok":         true,
		"novel_id":   sc.NovelID,
		"action":     "write_draft",
		"chapter_id": cur.ID,
		"version_id": cur.CurrentVersionID,
		"revision":   cur.Revision,
		"chapter":    chSummary,
	}, nil
}

// NovelChapterDelete soft-deletes a chapter after verifying it belongs to the run's novel.
func (w AgentNovelWorkspace) NovelChapterDelete(ctx context.Context, sc agentdomain.NovelToolScope, chapterID, reason string) (map[string]any, error) {
	ip, _, err := validateNovelToolScope(sc)
	if err != nil {
		return nil, err
	}
	if w.Content == nil {
		return nil, errors.New("content service unavailable")
	}
	cid := strings.TrimSpace(chapterID)
	if !scope.ValidID(cid) {
		return nil, errToolArg("valid chapter_id is required")
	}
	body, err := w.Content.GetBody(ctx, ip, cid)
	if err != nil || body.Chapter.NovelID != sc.NovelID {
		return nil, errToolArg("chapter not found in current novel")
	}
	res, err := w.Content.DeleteChapter(ctx, newContentCommand(ctx, ip), cid, contentdomain.RevisionCommand{
		ExpectedRevision: body.Chapter.Revision,
	})
	deleted, err := decodeContentResult[contentdomain.Chapter](res, err)
	if err != nil {
		return nil, err
	}
	msg := fmt.Sprintf("chapter %q soft-deleted", deleted.Title)
	if r := strings.TrimSpace(reason); r != "" {
		msg = fmt.Sprintf("chapter %q soft-deleted (%s)", deleted.Title, r)
	}
	return map[string]any{
		"ok":         true,
		"novel_id":   sc.NovelID,
		"chapter_id": deleted.ID,
		"deleted":    true,
		"message":    msg,
	}, nil
}

func projectNovelMap(n contentdomain.Novel) map[string]any {
	tags := n.Tags
	if tags == nil {
		tags = []string{}
	}
	return map[string]any{
		"id":                     n.ID,
		"title":                  n.Title,
		"summary":                n.Summary,
		"category":               n.Category,
		"status":                 n.Status,
		"target_words":           n.TargetWords,
		"target_completion_date": n.TargetCompletionDate,
		"word_count":             n.WordCount,
		"revision":               n.Revision,
		"logline":                n.Logline,
		"tags":                   tags,
		"tone":                   n.Tone,
		"narrative_pov":          n.NarrativePOV,
		"target_audience":        n.TargetAudience,
		"cover_file_id":          n.CoverFileID,
		"cover_prompt":           n.CoverPrompt,
	}
}

func projectVolumeMap(v contentdomain.Volume) map[string]any {
	return map[string]any{
		"id":       v.ID,
		"title":    v.Title,
		"summary":  v.Summary,
		"ordinal":  v.Position + 1,
		"revision": v.Revision,
	}
}

func projectVolumesSlice(items []contentdomain.Volume) []map[string]any {
	out := make([]map[string]any, 0, len(items))
	for _, v := range items {
		out = append(out, projectVolumeMap(v))
	}
	return out
}

func chapterSummaryMap(ch contentdomain.Chapter) map[string]any {
	return map[string]any{
		"id":                 ch.ID,
		"volume_id":          ch.VolumeID,
		"title":              ch.Title,
		"ordinal":            ch.Position + 1,
		"word_count":         ch.WordCount,
		"status":             ch.Status,
		"revision":           ch.Revision,
		"current_version_id": ch.CurrentVersionID,
		"outline_summary":    ch.OutlineSummary,
		"chapter_summary":    ch.ChapterSummary,
		"story_time":         ch.StoryTime,
	}
}

func truncateRunesAdapter(s string, maxRunes int) (string, bool) {
	if maxRunes <= 0 {
		return "", s != ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s, false
	}
	return string(runes[:maxRunes]), true
}

func clampLimitAdapter(val, def, max int) int {
	if val <= 0 {
		return def
	}
	if val > max {
		return max
	}
	return val
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func derefOptionalString(ptr *string, fallback string) string {
	if ptr == nil {
		return fallback
	}
	return strings.TrimSpace(*ptr)
}

func nonEmptyStringPtr(ptr *string) *string {
	if ptr == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*ptr)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func resolveEffectiveChapterWordLimits(
	ctx context.Context,
	repo agentdomain.CreatorWorkspacePreferenceRepository,
	tenantID, ownerUserID, novelID string,
) (minWords, targetWords, maxWords int) {
	minWords = agentdomain.DefaultChapterMinWords
	targetWords = agentdomain.DefaultChapterTargetWords
	maxWords = agentdomain.DefaultChapterMaxWords
	if repo == nil || strings.TrimSpace(ownerUserID) == "" {
		return minWords, targetWords, maxWords
	}
	applyWS := func(ws *agentdomain.CreatorWorkspacePreferences) {
		if ws == nil {
			return
		}
		if ws.ChapterMinWords != nil && *ws.ChapterMinWords > 0 {
			minWords = *ws.ChapterMinWords
		}
		if ws.ChapterTargetWords != nil && *ws.ChapterTargetWords > 0 {
			targetWords = *ws.ChapterTargetWords
		}
		if ws.ChapterMaxWords != nil && *ws.ChapterMaxWords > 0 {
			maxWords = *ws.ChapterMaxWords
		}
	}
	if globalWS, err := repo.GetCreatorWorkspacePreferences(ctx, tenantID, ownerUserID, "global"); err == nil {
		applyWS(globalWS)
	}
	if nid := strings.TrimSpace(novelID); scope.ValidID(nid) {
		if novelWS, err := repo.GetCreatorWorkspacePreferences(ctx, tenantID, ownerUserID, "novel:"+nid); err == nil {
			applyWS(novelWS)
		}
	}
	if minWords > maxWords {
		maxWords = minWords
	}
	if targetWords < minWords {
		targetWords = minWords
	}
	if targetWords > maxWords {
		targetWords = maxWords
	}
	return minWords, targetWords, maxWords
}

func wordLimitsSummary(currentWords int64, minW, targetW, maxW int) map[string]any {
	status := "ok"
	if int(currentWords) < minW {
		status = "under"
	} else if int(currentWords) > maxW {
		status = "over"
	}
	return map[string]any{
		"min_words":     minW,
		"target_words":  targetW,
		"max_words":     maxW,
		"current_words": currentWords,
		"status":        status,
	}
}

func (w AgentNovelWorkspace) validateChapterContentWordBounds(
	ctx context.Context,
	sc agentdomain.NovelToolScope,
	content *string,
	allowEmpty bool,
) (minW, targetW, maxW int, err error) {
	minW, targetW, maxW = resolveEffectiveChapterWordLimits(ctx, w.WorkspacePrefs, sc.TenantID, sc.OwnerUserID, sc.NovelID)
	if content == nil {
		return minW, targetW, maxW, nil
	}
	trimmed := strings.TrimSpace(*content)
	if allowEmpty && trimmed == "" {
		return minW, targetW, maxW, nil
	}
	words := int(contentdomain.Words(*content))
	if words < minW {
		return minW, targetW, maxW, errToolArg(
			"正文字数不足：当前仅 %d 字，低于当前作品单章最低字数要求（%d 字，推荐目标 %d 字，上限 %d 字）。请充分展开场景描写、人物对话、心理与动作细节，扩写至至少 %d 字后再提交。",
			words, minW, targetW, maxW, minW,
		)
	}
	if words > maxW {
		return minW, targetW, maxW, errToolArg(
			"正文字数超限：当前 %d 字，超过当前作品单章字数上限（%d 字，推荐目标 %d 字）。请精炼冗余描写至 %d 字以内后再提交。",
			words, maxW, targetW, maxW,
		)
	}
	return minW, targetW, maxW, nil
}
