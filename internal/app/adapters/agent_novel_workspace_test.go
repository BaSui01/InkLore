package adapters_test

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"testing"

	agentdomain "InkLore/internal/agent/domain"
	"InkLore/internal/app/adapters"
	contentapp "InkLore/internal/content/application"
	contentdomain "InkLore/internal/content/domain"
	outlineapp "InkLore/internal/outline/application"
	"InkLore/internal/platform/cursor"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	worldapp "InkLore/internal/worldview/application"
)

var (
	_ agentdomain.NovelWorkspacePort = adapters.AgentNovelWorkspace{}
	_ agentdomain.ToolGuardPort      = (*adapters.AgentToolGuard)(nil)
)

func TestAgentTaskResourcesSupportsWorkspaceResource(t *testing.T) {
	resources := adapters.AgentTaskResources{}
	principal := identity.Principal{
		TenantID: "11111111-1111-4111-8111-111111111111",
		UserID:   "22222222-2222-4222-8222-222222222222",
		Audience: "creator",
	}
	ref := &agentdomain.ResourceRef{
		ResourceType: "workspace",
		ResourceID:   principal.UserID,
	}

	rev, hash, err := resources.PrepareExecution(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), ref)
	if err != nil {
		t.Fatalf("PrepareExecution workspace failed: %v", err)
	}
	if rev != 1 || !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(hash) {
		t.Fatalf("unexpected workspace snapshot: rev=%d hash=%q", rev, hash)
	}
	rev2, hash2, err := resources.PrepareExecution(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), ref)
	if err != nil || rev2 != rev || hash2 != hash {
		t.Fatalf("expected deterministic workspace snapshot, got rev=%d hash=%q err=%v", rev2, hash2, err)
	}

	ok, err := resources.VerifySourceUnchanged(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), ref, rev, hash)
	if err != nil || !ok {
		t.Fatalf("VerifySourceUnchanged workspace failed: ok=%v err=%v", ok, err)
	}

	novelID := "33333333-3333-4333-8333-333333333333"
	boundRef := &agentdomain.ResourceRef{
		ResourceType: "workspace",
		ResourceID:   principal.UserID,
		NovelID:      &novelID,
	}
	okAfterBind, err := resources.VerifySourceUnchanged(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), boundRef, rev, hash)
	if err != nil || !okAfterBind {
		t.Fatalf("expected VerifySourceUnchanged to succeed after BindRunNovel, got ok=%v err=%v", okAfterBind, err)
	}
	if _, _, err := resources.PrepareExecution(context.Background(), principal, string(agentdomain.TaskKindChapterDraft), boundRef); err == nil {
		t.Fatal("expected workspace resource with novel_id to be rejected")
	}
}

func TestAgentToolGuardDegradesCleanlyWhenUnconfigured(t *testing.T) {
	guard := adapters.NewAgentToolGuard(nil, nil)
	decision, err := guard.EvaluateToolCall(context.Background(), agentdomain.ToolGuardInput{
		TenantID:    "11111111-1111-4111-8111-111111111111",
		RunID:       "44444444-4444-4444-8444-444444444444",
		ToolKey:     "novel_chapters",
		SideEffect:  string(agentdomain.SideEffectTransactional),
		Arguments:   json.RawMessage(`{"action":"create","title":"第一章"}`),
		Instruction: "Create chapter 1",
	})
	if err != nil {
		t.Fatalf("expected nil error when decision model unconfigured, got: %v", err)
	}
	if decision != nil {
		t.Fatalf("expected nil decision when unconfigured, got: %+v", decision)
	}
}

func TestAgentNovelWorkspace_UnboundNovelReadReturnsStructuredJSON(t *testing.T) {
	ws := adapters.AgentNovelWorkspace{
		Content:   &contentapp.Service{},
		Outline:   &outlineapp.Service{},
		Worldview: &worldapp.Service{},
	}
	sc := agentdomain.NovelToolScope{
		TenantID:    "11111111-1111-4111-8111-111111111111",
		OwnerUserID: "22222222-2222-4222-8222-222222222222",
	}

	res, err := ws.NovelProject(context.Background(), sc, json.RawMessage(`{"action":"get"}`))
	if err != nil {
		t.Fatalf("expected novel_project(get) without novel_id not to fail hard, got: %v", err)
	}
	if ok, _ := res["ok"].(bool); ok {
		t.Fatalf("expected ok=false for unbound novel, got %+v", res)
	}
	if _, err := ws.NovelChapters(context.Background(), sc, json.RawMessage(`{"action":"list"}`)); err != nil {
		t.Fatalf("expected novel_chapters(list) without novel_id not to fail hard, got: %v", err)
	}
	if _, err := ws.NovelOutline(context.Background(), sc, json.RawMessage(`{"action":"read"}`)); err != nil {
		t.Fatalf("expected novel_outline(read) without novel_id not to fail hard, got: %v", err)
	}
	resWV, err := ws.NovelWorldview(context.Background(), sc, json.RawMessage(`{"action":"query"}`))
	if err != nil {
		t.Fatalf("expected novel_worldview(query) without novel_id not to fail hard, got: %v", err)
	}
	if _, hasUnlinked := resWV["unlinked_entities"]; !hasUnlinked {
		t.Fatalf("expected unlinked_entities field in unbound novel_worldview(query), got %+v", resWV)
	}
	if _, err := ws.NovelWorldview(context.Background(), sc, json.RawMessage(`{"action":"batch_upsert_relations","relations":[]}`)); err == nil {
		t.Fatal("expected empty relations array to return validation error")
	}
}

type boundNovelStubRepo struct {
	contentapp.Repository
	novel contentdomain.Novel
}

func (r boundNovelStubRepo) Novel(context.Context, contentapp.Owner, string, bool) (contentdomain.Novel, error) {
	return r.novel, nil
}
func (boundNovelStubRepo) InsertNovel(context.Context, contentapp.Owner, contentdomain.Novel) error {
	return context.Canceled
}

type boundNovelUOW struct{}

func (boundNovelUOW) Within(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}

type boundNovelIdentity struct{}

func (boundNovelIdentity) Authenticate(context.Context, string, string) (identity.Principal, error) {
	return identity.Principal{}, nil
}
func (boundNovelIdentity) Authorize(_ context.Context, p identity.Principal, _ ...string) (identity.Principal, error) {
	return p, nil
}

type boundNovelScope struct{ novelID string }

func (s boundNovelScope) Assert(context.Context, scope.Principal, scope.Resource, scope.Action) (scope.Scope, error) {
	return scope.Scope{NovelID: &s.novelID}, nil
}
func (s boundNovelScope) AssertTrashOwner(context.Context, scope.Principal, scope.Resource, scope.Action) (scope.Scope, error) {
	return scope.Scope{NovelID: &s.novelID}, nil
}
func (boundNovelScope) UpsertScope(context.Context, scope.Projection, int64) error { return nil }
func (boundNovelScope) AppendRevision(context.Context, scope.Revision) error       { return nil }

type boundNovelIdemp struct{}

func (boundNovelIdemp) Execute(context.Context, idempotency.Request, idempotency.Authorize, idempotency.Command) (idempotency.Result, error) {
	return idempotency.Result{}, context.Canceled
}

type boundNovelCursor struct{}

func (boundNovelCursor) Encode(cursor.Binding, any) (string, error) { return "", nil }
func (boundNovelCursor) Decode(string, cursor.Binding, any) error   { return nil }

type boundNovelEvents struct{}

func (boundNovelEvents) Record(context.Context, contentapp.Event) error { return nil }

type boundNovelWorld struct{}

func (boundNovelWorld) EnsureWorld(context.Context, scope.Principal, string) error { return nil }

func TestAgentNovelWorkspace_NovelProjectCreateAlreadyBoundGuard(t *testing.T) {
	tenantID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	novelID := "33333333-3333-4333-8333-333333333333"
	svc, err := contentapp.New(contentapp.Options{
		Repo: boundNovelStubRepo{novel: contentdomain.Novel{
			ID:       novelID,
			TenantID: tenantID,
			OwnerID:  userID,
			Title:    "已绑定作品",
			Status:   "active",
			Revision: 2,
		}},
		UOW:         boundNovelUOW{},
		Scope:       boundNovelScope{novelID: novelID},
		Identity:    boundNovelIdentity{},
		Idempotency: boundNovelIdemp{},
		Cursor:      boundNovelCursor{},
		Events:      boundNovelEvents{},
		World:       boundNovelWorld{},
	})
	if err != nil {
		t.Fatalf("contentapp.New: %v", err)
	}
	ws := adapters.AgentNovelWorkspace{Content: svc}
	sc := agentdomain.NovelToolScope{
		TenantID:    tenantID,
		OwnerUserID: userID,
		NovelID:     novelID,
	}
	res, err := ws.NovelProject(context.Background(), sc, json.RawMessage(`{"action":"create","title":"重复书名"}`))
	if err != nil {
		t.Fatalf("NovelProject create on bound novel: %v", err)
	}
	if alreadyBound, _ := res["already_bound"].(bool); !alreadyBound {
		t.Fatalf("expected already_bound=true, got %+v", res)
	}
	if gotID, _ := res["novel_id"].(string); gotID != novelID {
		t.Fatalf("expected novel_id=%s, got %q", novelID, gotID)
	}
}

type wordLimitStubPrefsRepo struct {
	ws map[string]*agentdomain.CreatorWorkspacePreferences
}

func (r wordLimitStubPrefsRepo) GetCreatorWorkspacePreferences(_ context.Context, _, _, scopeKey string) (*agentdomain.CreatorWorkspacePreferences, error) {
	return r.ws[scopeKey], nil
}
func (r wordLimitStubPrefsRepo) SaveCreatorWorkspacePreferences(context.Context, string, string, agentdomain.CreatorWorkspacePreferences) error {
	return nil
}
func (r wordLimitStubPrefsRepo) ListCreatorNovelAgentPreferences(context.Context, string, string, string) ([]agentdomain.CreatorAgentPreference, error) {
	return nil, nil
}
func (r wordLimitStubPrefsRepo) ReplaceCreatorNovelAgentPreferences(context.Context, string, string, string, []agentdomain.CreatorAgentPreference) error {
	return nil
}

func TestAgentNovelWorkspace_ChapterWordBoundsEnforcement(t *testing.T) {
	tenantID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	novelID := "33333333-3333-4333-8333-333333333333"
	chapterID := "44444444-4444-4444-8444-444444444444"
	svc, err := contentapp.New(contentapp.Options{
		Repo: boundNovelStubRepo{novel: contentdomain.Novel{
			ID:       novelID,
			TenantID: tenantID,
			OwnerID:  userID,
			Title:    "青云格物录",
			Status:   "active",
			Revision: 1,
		}},
		UOW:         boundNovelUOW{},
		Scope:       boundNovelScope{novelID: novelID},
		Identity:    boundNovelIdentity{},
		Idempotency: boundNovelIdemp{},
		Cursor:      boundNovelCursor{},
		Events:      boundNovelEvents{},
		World:       boundNovelWorld{},
	})
	if err != nil {
		t.Fatalf("contentapp.New: %v", err)
	}
	minW, targetW, maxW := 1000, 1500, 2000
	ws := adapters.AgentNovelWorkspace{
		Content: svc,
		WorkspacePrefs: wordLimitStubPrefsRepo{
			ws: map[string]*agentdomain.CreatorWorkspacePreferences{
				"novel:" + novelID: {
					ChapterMinWords:    &minW,
					ChapterTargetWords: &targetW,
					ChapterMaxWords:    &maxW,
				},
			},
		},
	}
	sc := agentdomain.NovelToolScope{
		TenantID:    tenantID,
		OwnerUserID: userID,
		NovelID:     novelID,
	}

	shortBody := strings.Repeat("云", 75)
	argsUnder, _ := json.Marshal(map[string]any{
		"action":     "write_draft",
		"chapter_id": chapterID,
		"content":    shortBody,
	})
	if _, err := ws.NovelChapters(context.Background(), sc, argsUnder); err == nil || !strings.Contains(err.Error(), "正文字数不足") {
		t.Fatalf("expected under-limit error for 75-word stub, got: %v", err)
	}

	longBody := strings.Repeat("风", 2200)
	argsOver, _ := json.Marshal(map[string]any{
		"action":     "write_draft",
		"chapter_id": chapterID,
		"content":    longBody,
	})
	if _, err := ws.NovelChapters(context.Background(), sc, argsOver); err == nil || !strings.Contains(err.Error(), "正文字数超限") {
		t.Fatalf("expected over-limit error for 2200-word body, got: %v", err)
	}
}

func TestParseLLMToolGuardJSON(t *testing.T) {
	ok := adapters.ParseLLMToolGuardJSON("```json\n{\"verdict\":\"approve\",\"confidence\":0.94,\"reason\":\"普通章节扩写，安全可逆\"}\n```")
	if ok.Verdict != "approve" || ok.Confidence != 0.94 || ok.Source != "llm_reviewer" {
		t.Fatalf("unexpected parsed decision: %+v", ok)
	}
	unknown := adapters.ParseLLMToolGuardJSON(`{"verdict":"something_weird","confidence":80,"reason":"不确定"}`)
	if unknown.Verdict != "require_human" || unknown.Confidence != 0.8 {
		t.Fatalf("expected fallback to require_human and scaled confidence 0.8, got: %+v", unknown)
	}
	malformed := adapters.ParseLLMToolGuardJSON("not json at all")
	if malformed.Verdict != "require_human" {
		t.Fatalf("expected require_human on malformed output, got: %+v", malformed)
	}
}

type chapterLookupStubRepo struct {
	boundNovelStubRepo
	chapters []contentdomain.ChapterRecord
}

func (r chapterLookupStubRepo) ListChapters(_ context.Context, o contentapp.Owner, _ contentapp.Query) ([]contentdomain.Chapter, error) {
	items := make([]contentdomain.Chapter, 0, len(r.chapters))
	for _, ch := range r.chapters {
		if o.NovelID == "" || ch.NovelID == o.NovelID {
			items = append(items, ch.Chapter)
		}
	}
	return items, nil
}

func (r chapterLookupStubRepo) Chapter(_ context.Context, _ contentapp.Owner, id string, _ bool) (contentdomain.ChapterRecord, error) {
	for _, ch := range r.chapters {
		if ch.ID == id {
			return ch, nil
		}
	}
	return contentdomain.ChapterRecord{}, context.Canceled
}

func TestAgentNovelWorkspace_NovelChaptersReadByTitleAndArgError(t *testing.T) {
	tenantID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	novelID := "33333333-3333-4333-8333-333333333333"
	chapterID := "55555555-5555-4555-8555-555555555555"
	volumeID := "66666666-6666-4666-8666-666666666666"
	repo := chapterLookupStubRepo{
		boundNovelStubRepo: boundNovelStubRepo{
			novel: contentdomain.Novel{
				ID:       novelID,
				TenantID: tenantID,
				OwnerID:  userID,
				Title:    "青云格物录",
				Status:   "active",
				Revision: 1,
			},
		},
		chapters: []contentdomain.ChapterRecord{
			{
				Chapter: contentdomain.Chapter{
					ID:        chapterID,
					NovelID:   novelID,
					VolumeID:  volumeID,
					Title:     "第一章 实测序幕",
					Status:    "draft",
					WordCount: 71,
					Revision:  8,
				},
				Body: "青石试炼台上微风拂过，沈砚握紧竹尺与铜针。",
			},
		},
	}
	svc, err := contentapp.New(contentapp.Options{
		Repo:        repo,
		UOW:         boundNovelUOW{},
		Scope:       boundNovelScope{novelID: novelID},
		Identity:    boundNovelIdentity{},
		Idempotency: boundNovelIdemp{},
		Cursor:      boundNovelCursor{},
		Events:      boundNovelEvents{},
		World:       boundNovelWorld{},
	})
	if err != nil {
		t.Fatalf("contentapp.New: %v", err)
	}
	ws := adapters.AgentNovelWorkspace{Content: svc}
	sc := agentdomain.NovelToolScope{
		TenantID:    tenantID,
		OwnerUserID: userID,
		NovelID:     novelID,
	}

	res, err := ws.NovelChapters(context.Background(), sc, json.RawMessage(`{"action":"read","title":"第一章 实测序幕"}`))
	if err != nil {
		t.Fatalf("expected title-resolved read to succeed, got err: %v", err)
	}
	if ok, _ := res["ok"].(bool); !ok || res["chapter_id"] != chapterID {
		t.Fatalf("unexpected chapter read result: %+v", res)
	}

	_, missingErr := ws.NovelChapters(context.Background(), sc, json.RawMessage(`{"action":"read","title":"不存在的章节"}`))
	if !errors.Is(missingErr, agentdomain.ErrToolArgumentsInvalid) {
		t.Fatalf("expected unknown chapter title to return ErrToolArgumentsInvalid, got: %v", missingErr)
	}
}

type createNovelCaptureRepo struct {
	boundNovelStubRepo
	inserted []contentdomain.Novel
}

func (r *createNovelCaptureRepo) InsertNovel(_ context.Context, _ contentapp.Owner, novel contentdomain.Novel) error {
	r.inserted = append(r.inserted, novel)
	return nil
}

type createNovelExecIdemp struct{}

func (createNovelExecIdemp) Execute(ctx context.Context, _ idempotency.Request, auth idempotency.Authorize, cmd idempotency.Command) (idempotency.Result, error) {
	if auth != nil {
		if err := auth(ctx); err != nil {
			return idempotency.Result{}, err
		}
	}
	outcome, err := cmd(ctx)
	if err != nil {
		return idempotency.Result{}, err
	}
	if outcome.PublicError != nil {
		return idempotency.Result{}, outcome.PublicError
	}
	return outcome.Result, nil
}

func TestAgentNovelWorkspace_NovelProjectCreateIgnoresEmptyOptionalStrings(t *testing.T) {
	tenantID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	repo := &createNovelCaptureRepo{}
	svc, err := contentapp.New(contentapp.Options{
		Repo:        repo,
		UOW:         boundNovelUOW{},
		Scope:       boundNovelScope{},
		Identity:    boundNovelIdentity{},
		Idempotency: createNovelExecIdemp{},
		Cursor:      boundNovelCursor{},
		Events:      boundNovelEvents{},
		World:       boundNovelWorld{},
	})
	if err != nil {
		t.Fatalf("contentapp.New: %v", err)
	}
	ws := adapters.AgentNovelWorkspace{Content: svc}
	sc := agentdomain.NovelToolScope{
		TenantID:    tenantID,
		OwnerUserID: userID,
	}

	args := json.RawMessage(`{
		"action": "create",
		"title": "灵衡纪",
		"category": "仙侠/科学修仙",
		"summary": "保留传统仙侠宗门与灵脉氛围。",
		"logline": "边镇灵潮吞没故乡后，年轻修士以可验证的试验追查灵脉危机。",
		"tone": "沉稳、悬疑、富有思辨，兼具仙侠冒险感",
		"narrative_pov": "第三人称限知，主要跟随沈砚秋",
		"target_audience": "喜爱仙侠与奇幻冒险的成年读者",
		"tags": ["原创仙侠", "科学修仙"],
		"target_words": 1000000,
		"status": "创作中",
		"cover_file_id": "",
		"cover_prompt": "",
		"target_completion_date": ""
	}`)
	res, err := ws.NovelProject(context.Background(), sc, args)
	if err != nil {
		t.Fatalf("expected novel_project(create) with empty optional strings to succeed, got: %v", err)
	}
	if ok, _ := res["ok"].(bool); !ok {
		t.Fatalf("expected ok=true, got %+v", res)
	}
	if len(repo.inserted) != 1 {
		t.Fatalf("expected 1 inserted novel, got %d", len(repo.inserted))
	}
	got := repo.inserted[0]
	if got.TargetCompletionDate != nil {
		t.Fatalf("expected TargetCompletionDate to be nil, got %q", *got.TargetCompletionDate)
	}
	if got.CoverFileID != nil {
		t.Fatalf("expected CoverFileID to be nil, got %q", *got.CoverFileID)
	}
	if got.Tone != "沉稳、悬疑、富有思辨，兼具仙侠冒险感" || got.NarrativePOV != "第三人称限知，主要跟随沈砚秋" {
		t.Fatalf("unexpected novel metadata: %+v", got)
	}
}

func TestNormalizeKnowledgeCategory(t *testing.T) {
	cases := []struct {
		raw      string
		fallback string
		want     string
	}{
		{"style", contentdomain.KnowledgeCategoryWebNote, contentdomain.KnowledgeCategoryStyleBible},
		{"Style_Guide", contentdomain.KnowledgeCategoryWebNote, contentdomain.KnowledgeCategoryStyleBible},
		{"world", contentdomain.KnowledgeCategoryWebNote, contentdomain.KnowledgeCategoryWorldDoc},
		{"term", contentdomain.KnowledgeCategoryWebNote, contentdomain.KnowledgeCategoryGlossary},
		{"reference", contentdomain.KnowledgeCategoryWebNote, contentdomain.KnowledgeCategoryResearch},
		{"note", contentdomain.KnowledgeCategoryStyleBible, contentdomain.KnowledgeCategoryWebNote},
		{"  ", contentdomain.KnowledgeCategoryWebNote, contentdomain.KnowledgeCategoryWebNote},
		{"unknown_custom", contentdomain.KnowledgeCategoryWebNote, "unknown_custom"},
	}
	for _, tc := range cases {
		if got := adapters.NormalizeKnowledgeCategory(tc.raw, tc.fallback); got != tc.want {
			t.Errorf("NormalizeKnowledgeCategory(%q, %q) = %q, want %q", tc.raw, tc.fallback, got, tc.want)
		}
	}
}
