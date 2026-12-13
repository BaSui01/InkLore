package app_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/app/adapters"
	content "InkLore/internal/content/application"
	cd "InkLore/internal/content/domain"
	ci "InkLore/internal/content/infrastructure"
	inspiration "InkLore/internal/inspiration/application"
	ii "InkLore/internal/inspiration/infrastructure"
	"InkLore/internal/platform/cursor"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"
	"github.com/google/uuid"
)

type sourceEvents struct{ rejectCreate bool }

func (e *sourceEvents) Record(_ context.Context, event content.Event) error {
	if e.rejectCreate && event.Action == "chapter.created" {
		return fmt.Errorf("injected rollback")
	}
	return nil
}
func (*sourceEvents) EnsureWorld(context.Context, scope.Principal, string) error { return nil }

func TestQuestionSourceBindingsAndAdoptionPG(t *testing.T) {
	f := newQuestionFixture(t)
	ctx := context.Background()
	p := f.principal
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	idem, err := idempotency.New(f.manager, bytes.Repeat([]byte{3}, 32))
	check(err)
	codec, err := cursor.New(bytes.Repeat([]byte{4}, 32))
	check(err)
	events := &sourceEvents{}
	svc, err := content.New(content.Options{Repo: ci.NewRepository(f.manager), Scope: scope.New(f.manager), Identity: f.identity, UOW: f.manager, Idempotency: idem, Cursor: codec, Events: events, World: events})
	check(err)
	knowledge, err := content.NewKnowledgeMediaService(content.KnowledgeMediaOptions{Repo: ci.NewKnowledgeMediaRepository(f.manager), UoW: f.manager, Identity: f.identity})
	check(err)
	insp, err := inspiration.NewService(inspiration.Options{Scope: scope.New(f.manager), Repository: ii.NewRepository(f.manager), UoW: f.manager})
	check(err)
	ws := adapters.AgentNovelWorkspace{Content: svc, KnowledgeMedia: knowledge}
	sc := d.NovelToolScope{TenantID: p.TenantID, OwnerUserID: p.UserID, OwnerSessionID: p.SessionID, ExecutionKey: uuid.NewString()}
	createNovel := func() string {
		t.Helper()
		result, err := ws.NovelProject(ctx, sc, []byte(`{"action":"create","title":"Source test"}`))
		check(err)
		sc.ExecutionKey = uuid.NewString()
		return result["novel_id"].(string)
	}
	other := createNovel()
	sc.NovelID = createNovel()
	draft := strings.Repeat("正文", d.DefaultChapterTargetWords/2)
	create, _ := json.Marshal(map[string]string{"action": "create", "title": "Chapter", "content": draft})
	events.rejectCreate = true
	if _, err = ws.NovelChapters(ctx, sc, create); err == nil {
		t.Fatal("expected failure while committing chapter event")
	}
	f.assertScalar(t, 0, "SELECT count(*) FROM content_volumes WHERE novel_id=?", sc.NovelID)
	f.assertScalar(t, 0, "SELECT count(*) FROM content_chapters WHERE novel_id=?", sc.NovelID)
	events.rejectCreate = false
	chapter, err := ws.NovelChapters(ctx, sc, create)
	check(err)
	id := chapter["chapter_id"].(string)
	repeated, err := ws.NovelChapters(ctx, sc, create)
	check(err)
	if repeated["chapter_id"] != id {
		t.Fatal("same execution created a second chapter")
	}
	f.assertScalar(t, 1, "SELECT count(*) FROM content_chapter_versions WHERE chapter_id=? AND body=? AND source='agent'", id, draft)
	createDoc := func(novel *string, pinned bool) cd.KnowledgeDoc {
		doc, err := knowledge.CreateKnowledgeDoc(ctx, p, cd.CreateKnowledgeDoc{NovelID: novel, Category: cd.KnowledgeCategoryResearch, Title: "Research", Content: strings.Repeat("资料", 480), Pinned: pinned})
		check(err)
		return doc
	}
	own, otherDoc := createDoc(&sc.NovelID, false), createDoc(&other, false)
	createDoc(nil, true)
	args := func(action, doc string) []byte {
		return []byte(fmt.Sprintf(`{"action":%q,"doc_id":%q,"scope":"novel","max_chars":200}`, action, doc))
	}
	if _, err = ws.NovelKnowledge(ctx, sc, args("read", otherDoc.ID)); err == nil {
		t.Fatal("read escaped novel scope")
	}
	if _, err = ws.NovelKnowledge(ctx, sc, args("save_note", otherDoc.ID)); err == nil {
		t.Fatal("write escaped novel scope")
	}
	hits, err := knowledge.SearchKnowledge(ctx, p, cd.KnowledgeSearchRequest{NovelID: &sc.NovelID, OnlyNovel: true, Query: "资料", Limit: 1})
	check(err)
	if len(hits.Hits) != 1 || hits.Hits[0].DocID != own.ID || hits.Hits[0].Revision != 1 {
		t.Fatal("global or foreign hit consumed candidate budget")
	}
	first, err := ws.NovelKnowledge(ctx, sc, args("read", own.ID))
	check(err)
	page := first["doc"].(map[string]any)
	if *page["next_offset"].(*int) != 200 || len([]rune(page["content"].(string))) != 200 {
		t.Fatal("invalid page")
	}
	raw, err := json.Marshal(first)
	check(err)
	sc.SourceBindings = d.ToolContextSources("novel_knowledge", string(raw))
	_, err = knowledge.UpdateKnowledgeDoc(ctx, p, own.ID, cd.UpdateKnowledgeDoc{ExpectedRevision: 1, Category: own.Category, Content: "作者已经更新", Title: own.Title}, nil)
	check(err)
	if _, err = ws.NovelKnowledge(ctx, sc, args("save_note", own.ID)); err == nil {
		t.Fatal("stale knowledge write replaced author revision")
	}
	if _, err = ws.NovelKnowledge(ctx, sc, []byte(fmt.Sprintf(`{"action":"read","doc_id":%q,"offset":200,"expected_revision":1}`, own.ID))); err == nil {
		t.Fatal("continued paging across revisions")
	}
	card := uuid.NewString()
	check(f.db.Exec(`INSERT INTO inspiration_cards(id,tenant_id,owner_user_id,novel_id,title,category,body,source_kind,fingerprint) VALUES(?,?,?,?,'Adopted','setting','Adopted marker','original',repeat('a',64))`, card, p.TenantID, p.UserID, sc.NovelID).Error)
	check(f.db.Exec(`INSERT INTO inspiration_adoptions(tenant_id,card_id,actor_user_id,target_domain,target_id,target_revision,target_hash) VALUES(?,?,?,'content',?,1,?)`, p.TenantID, card, p.UserID, id, d.ContentDigest(draft)).Error)
	compiler := adapters.NewAgentContextCompiler(svc, knowledge, nil, nil, insp)
	in := d.ContextCompileInput{TenantID: p.TenantID, OwnerUserID: p.UserID, OwnerSessionID: p.SessionID, NovelID: sc.NovelID, ChapterID: id, SourceHash: d.ContentDigest(draft), SourceRevision: 1, MaxTokens: 6000}
	snapshot, err := compiler.CompileRunContext(ctx, in)
	check(err)
	if !strings.Contains(snapshot.ContextText, "Adopted marker") {
		t.Fatal("missing adopted card")
	}
	check(f.db.Exec("UPDATE inspiration_adoptions SET state='revoked',revoked_at=now(),revoke_reason='retracted' WHERE card_id=?", card).Error)
	revised, err := compiler.CompileRunContext(ctx, in)
	check(err)
	if strings.Contains(revised.ContextText, "Adopted marker") {
		t.Fatal("revoked card still used")
	}
	sc.SourceBindings = snapshot.Sources
	sc.ExecutionKey = uuid.NewString()
	writeArgs, _ := json.Marshal(map[string]string{"chapter_id": id, "action": "write_draft", "content": strings.Repeat("新稿", d.DefaultChapterTargetWords/2), "title": "Changed title"})
	_, err = ws.NovelChapters(ctx, sc, writeArgs)
	check(err)
	f.assertScalar(t, 2, "SELECT count(*) FROM content_chapter_versions WHERE chapter_id=?", id)
	sc.ExecutionKey = uuid.NewString()
	if _, err = ws.NovelChapters(ctx, sc, writeArgs); err == nil {
		t.Fatal("stale chapter write accepted")
	}
	if _, err = compiler.CompileRunContext(ctx, in); err == nil {
		t.Fatal("compiled frozen offsets from wrong chapter revision")
	}
}

func TestQuestionArtifactAuditPaginationPG(t *testing.T) {
	f := newQuestionFixture(t)
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	run, q := f.newWaiting(t)
	p := f.principal
	text := "sensitive author marker"
	now := time.Now().UTC()
	hash := d.ContentDigest(text)
	art := &d.AgentArtifact{ID: uuid.NewString(), CreatedAt: now, UpdatedAt: now, RunID: run.ID, NodeID: q.NodeID, Kind: d.ArtifactKindChapterDraft, SourceRevision: 1, ContentHash: hash, TextContent: &text, QualityStatus: "passed", QualityHash: hash}
	sources := []d.AgentContextSource{{TenantID: p.TenantID, RunID: run.ID, NodeID: q.NodeID, InvocationKey: q.NodeID + "/0", SourceDomain: "content", SourceType: "chapter", SourceID: uuid.NewString(), SourceRevision: 1, ContentHash: hash, MemoryKind: d.MemoryKindOwnerSnapshot, TokenCount: 1, Estimated: true, Disposition: d.DispositionIncluded}}
	check(f.manager.Within(ctx, func(tx context.Context) error {
		if err := f.repo.CreateArtifact(tx, p.TenantID, art); err != nil {
			return err
		}
		if err := f.repo.SaveContextSources(tx, p.TenantID, sources); err != nil {
			return err
		}
		return f.repo.SaveContextSources(tx, p.TenantID, sources)
	}))
	got, err := f.repo.GetArtifact(ctx, p.TenantID, art.ID)
	check(err)
	if len(got.Sources) != 1 || got.Sources[0].SourceID != sources[0].SourceID || got.QualityHash != hash {
		t.Fatal("lost or duplicated artifact evidence")
	}
	// Approval metadata and execution digests can be inspected after the event
	// retention window without exposing the arguments or decision explanation.
	executionID := uuid.NewString()
	check(f.db.Exec(`INSERT INTO agent_executions
		(id, tenant_id, run_id, node_id, tool_version_id, execution_key, iteration, call_index, arguments_hash, frozen_arguments, status, result_hash, fencing_token, job_epoch)
		VALUES(?,?,?,?,?,?,1,0,?,jsonb_build_object('body',?::text),'succeeded',?,1,1)`,
		executionID, p.TenantID, run.ID, q.NodeID, f.toolVersion, uuid.NewString(), hash, text, hash).Error)
	check(f.db.Exec(`INSERT INTO agent_approvals
		(tenant_id, owner_user_id, run_id, node_id, execution_id, tool_version_id, arguments_hash, source_revision, status, expires_at, decided_at, decided_by, decision_reason)
		VALUES(?,?,?,?,?,?,?,1,'consumed',now()+interval '1 minute',now(),?,?)`,
		p.TenantID, p.UserID, run.ID, q.NodeID, executionID, f.toolVersion, hash, p.UserID, text).Error)
	check(f.db.Exec(`INSERT INTO agent_run_events(tenant_id,run_id,seq,event_name,payload)
 SELECT ?,?,n,'tool.completed',jsonb_build_object('tool_key','novel_chapters','success',true,'result_summary',?::text) FROM generate_series(100,310) AS n`, p.TenantID, run.ID, text).Error)
	check(f.db.Exec("UPDATE platform_memberships SET roles=ARRAY['creator','auditor'] WHERE tenant_id=? AND user_id=?", p.TenantID, p.UserID).Error)
	session, err := f.identity.Login(ctx, identity.LoginInput{Email: p.UserID + "@example.invalid", Password: "isolated-question-password", TenantID: p.TenantID, Audience: "admin"})
	check(err)
	f.token = session.AccessToken
	after := ""
	var last int64
	for count := 0; count < 4; count++ {
		path := "/v1/agents/audit/runs/" + run.ID + "/detail?limit=100&cursor=" + url.QueryEscape(after)
		status, raw, _, err := f.request("GET", path, "", nil)
		check(err)
		if status != 200 || bytes.Contains(raw, []byte(text)) {
			t.Fatalf("audit response invalid: %d", status)
		}
		var env struct {
			Data d.AuditRunDetailView `json:"data"`
		}
		check(json.Unmarshal(raw, &env))
		if len(env.Data.Artifacts) != 1 || env.Data.Artifacts[0].SourceCount != 1 || env.Data.Artifacts[0].QualityStatus != "passed" {
			t.Fatal("missing redacted artifact metadata")
		}
		if len(env.Data.Executions) != 1 {
			t.Fatal("missing execution record")
		}
		execution := env.Data.Executions[0]
		if execution.DecidedBy == nil || *execution.DecidedBy != p.UserID || execution.Decision == nil || *execution.Decision != "consumed" || execution.ResultHash == nil || *execution.ResultHash != hash {
			t.Fatal("missing reviewer, decision or result digest")
		}
		for _, event := range env.Data.Events {
			if event.Seq <= last || (last >= 100 && event.Seq != last+1) {
				t.Fatalf("non-contiguous audit event: %d after %d", event.Seq, last)
			}
			last = event.Seq
		}
		if !env.Data.HasMore {
			break
		}
		if env.Data.NextCursor == nil {
			t.Fatal("missing audit cursor")
		}
		after = *env.Data.NextCursor
	}
	if last != 310 {
		t.Fatalf("audit timeline truncated at %d", last)
	}
	status, _, _, err := f.request("GET", "/v1/agents/audit/runs/"+uuid.NewString()+"/detail?cursor="+url.QueryEscape(after), "", nil)
	check(err)
	if status != 400 {
		t.Fatalf("expected a cursor bound to one run, got %d", status)
	}
}
