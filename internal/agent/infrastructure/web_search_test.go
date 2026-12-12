package infrastructure

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/httpguard"
)

func TestWebSearchRunner_SearXNGSuccess(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"results": []map[string]string{
				{"title": "Tang Dynasty", "content": "Historical context", "url": "https://example.org/tang"},
			},
		})
	}))
	defer srv.Close()

	runner := newWebSearchRunner(WebSearchConfig{SearxngURLs: srv.URL, HTTPClient: srv.Client()})
	output, err := runner.Execute(context.Background(), json.RawMessage(`{"query":"唐代科举","max_results":3}`))
	if err != nil {
		t.Fatalf("expected success, got error: %v", err)
	}
	if output["provider"] != "searxng" {
		t.Fatalf("expected provider searxng, got %v", output["provider"])
	}
	encoded, err := json.Marshal(output)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	if err := validateToolDocument(json.RawMessage(WebSearchOutputSchema), encoded); err != nil {
		t.Fatalf("output failed schema validation: %v", err)
	}
}

func TestWebSearchRunner_MultiEngineAndMultiKeyFailover(t *testing.T) {
	calls := 0
	bochaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		auth := r.Header.Get("Authorization")
		if auth == "Bearer bad-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if auth != "Bearer good-key" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{
				"webPages": map[string]any{
					"value": []map[string]string{
						{"name": "博查结果", "summary": "长安城坊市制度考据", "url": "https://example.org/bocha"},
					},
				},
			},
		})
	}))
	defer bochaSrv.Close()

	runner := newWebSearchRunner(WebSearchConfig{HTTPClient: bochaSrv.Client()})
	// Simulate dispatchProvider failover across multiple keys on Bocha
	items, err := runner.searchBocha(context.Background(), bochaSrv.URL, "bad-key", "长安坊市", 3)
	if err == nil || len(items) != 0 {
		t.Fatalf("expected bad-key to fail, got err=%v items=%v", err, items)
	}
	items, err = runner.searchBocha(context.Background(), bochaSrv.URL, "good-key", "长安坊市", 3)
	if err != nil || len(items) != 1 || items[0].Title != "博查结果" {
		t.Fatalf("expected good-key to succeed, got err=%v items=%v", err, items)
	}
	if calls != 2 {
		t.Fatalf("expected 2 upstream calls, got %d", calls)
	}

	// Verify Exa, Serper, Brave adapters parse results cleanly
	exaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") != "exa-k" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"results": []map[string]string{{"title": "Exa Title", "text": "Exa Snippet", "url": "https://example.org/exa"}},
		})
	}))
	defer exaSrv.Close()
	if got, err := newWebSearchRunner(WebSearchConfig{HTTPClient: exaSrv.Client()}).searchExa(context.Background(), exaSrv.URL, "exa-k", "test", 2); err != nil || len(got) != 1 {
		t.Fatalf("exa failed: err=%v got=%v", err, got)
	}

	serperSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-API-KEY") != "serper-k" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"organic": []map[string]string{{"title": "Serper Title", "snippet": "Serper Snippet", "link": "https://example.org/serper"}},
		})
	}))
	defer serperSrv.Close()
	if got, err := newWebSearchRunner(WebSearchConfig{HTTPClient: serperSrv.Client()}).searchSerper(context.Background(), serperSrv.URL, "serper-k", "test", 2); err != nil || len(got) != 1 {
		t.Fatalf("serper failed: err=%v got=%v", err, got)
	}

	braveSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Subscription-Token") != "brave-k" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"web": map[string]any{
				"results": []map[string]string{{"title": "Brave Title", "description": "Brave Snippet", "url": "https://example.org/brave"}},
			},
		})
	}))
	defer braveSrv.Close()
	if got, err := newWebSearchRunner(WebSearchConfig{HTTPClient: braveSrv.Client()}).searchBrave(context.Background(), braveSrv.URL, "brave-k", "test", 2); err != nil || len(got) != 1 {
		t.Fatalf("brave failed: err=%v got=%v", err, got)
	}

	anySearchSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/search" || r.Header.Get("Authorization") != "Bearer any-k" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"results": []map[string]string{{"title": "AnySearch Title", "snippet": "AnySearch Snippet", "url": "https://example.org/anysearch"}},
			},
		})
	}))
	defer anySearchSrv.Close()
	if got, err := newWebSearchRunner(WebSearchConfig{HTTPClient: anySearchSrv.Client()}).searchAnySearch(context.Background(), anySearchSrv.URL, "any-k", "test", 2); err != nil || len(got) != 1 || got[0].Title != "AnySearch Title" {
		t.Fatalf("anysearch failed: err=%v got=%v", err, got)
	}

	jinaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Accept") != "application/json" || r.Header.Get("Authorization") != "Bearer jina-k" || r.URL.Query().Get("q") != "test" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 200,
			"data": []map[string]string{{"title": "Jina Title", "description": "Jina Desc", "url": "https://example.org/jina"}},
		})
	}))
	defer jinaSrv.Close()
	if got, err := newWebSearchRunner(WebSearchConfig{HTTPClient: jinaSrv.Client()}).searchJina(context.Background(), jinaSrv.URL, "jina-k", "test", 2); err != nil || len(got) != 1 || got[0].Title != "Jina Title" {
		t.Fatalf("jina failed: err=%v got=%v", err, got)
	}
}

func TestWebFetchRunner_StripsHTMLAndBlocksLoopback(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<html><head><title>盛唐长安</title><script>alert(1)</script></head><body><h1>朱雀大街</h1><p>百千家似围棋局。</p></body></html>`))
	}))
	defer srv.Close()

	// Test clean HTML extraction with test client
	runner := newWebFetchRunner(srv.Client())
	out, err := runner.Execute(context.Background(), json.RawMessage(`{"url":"`+srv.URL+`","max_chars":500}`))
	if err != nil {
		t.Fatalf("expected web_fetch extraction success, got %v", err)
	}
	if out["title"] != "盛唐长安" {
		t.Fatalf("unexpected title: %v", out["title"])
	}
	content, _ := out["content"].(string)
	if !strings.Contains(content, "朱雀大街") || strings.Contains(content, "alert(1)") {
		t.Fatalf("unexpected cleaned content: %q", content)
	}

	// Default production runner must block loopback SSRF
	prodRunner := newWebFetchRunner(httpguard.NewClient(httpguard.Policy{DisableProxy: true}))
	if _, err := prodRunner.Execute(context.Background(), json.RawMessage(`{"url":"http://127.0.0.1:8080/healthz"}`)); err == nil {
		t.Fatalf("expected loopback URL to be blocked by SSRF policy")
	}
}

func TestToolExecutor_RegistersNovelAndSearchBuiltinTools(t *testing.T) {
	executor := NewToolExecutor(nil)
	expectedKeys := []string{
		webResearchToolKey,
		novelProjectToolKey,
		novelChaptersToolKey,
		novelChapterDeleteToolKey,
		novelOutlineToolKey,
		novelWorldviewToolKey,
		novelKnowledgeToolKey,
		novelGenerateImageToolKey,
	}
	if len(executor.handlers) != len(expectedKeys) {
		t.Fatalf("expected %d registered handlers, got %d", len(expectedKeys), len(executor.handlers))
	}
	for _, key := range expectedKeys {
		handler, ok := executor.handlers[key]
		if !ok {
			t.Fatalf("expected %s handler to be registered", key)
		}
		if err := d.ValidateToolJSONSchema(handler.tool.InputSchema, key+".input_schema"); err != nil {
			t.Fatalf("invalid input schema for %s: %v", key, err)
		}
		if err := d.ValidateToolJSONSchema(handler.tool.OutputSchema, key+".output_schema"); err != nil {
			t.Fatalf("invalid output schema for %s: %v", key, err)
		}
	}
	if _, ok := executor.handlers["platform_utc_now"]; ok {
		t.Fatalf("platform_utc_now must be removed")
	}
	if !sameSchema(executor.handlers[webResearchToolKey].tool.InputSchema, WebResearchInputSchema) {
		t.Fatalf("web_research input schema mismatch")
	}
	if !sameSchema(executor.handlers[webResearchToolKey].tool.OutputSchema, WebResearchOutputSchema) {
		t.Fatalf("web_research output schema mismatch")
	}
	if err := validateToolDocument(json.RawMessage(WebResearchInputSchema), []byte(`{"action":"search","query":"长安十二时辰","max_results":5}`)); err != nil {
		t.Fatalf("valid web_research search input rejected: %v", err)
	}
	if err := validateToolDocument(json.RawMessage(WebResearchInputSchema), []byte(`{"action":"fetch","url":"https://example.org","max_chars":1000}`)); err != nil {
		t.Fatalf("valid web_research fetch input rejected: %v", err)
	}
	if err := validateToolDocument(json.RawMessage(WebResearchInputSchema), []byte(`{}`)); err == nil {
		t.Fatalf("expected empty web_research input without action to be rejected")
	}
	if err := validateToolDocument(json.RawMessage(NovelChapterDeleteInputSchema), []byte(`{"chapter_id":"11111111-1111-4111-8111-111111111111","reason":"duplicate"}`)); err != nil {
		t.Fatalf("valid novel_chapter_delete input rejected: %v", err)
	}

	// Verify ToolExecutionStatus rules for read_only vs transactional builtins
	repo := &stubGovernanceRepo{}
	execWithRepo := NewToolExecutor(repo)
	if got := execWithRepo.BuiltinTools(); len(got) != 11 {
		t.Fatalf("expected 11 builtin tools (8 handlers + ask_user + delegate_subagent + list_subagents), got %d", len(got))
	}
	tenantID := "11111111-1111-4111-8111-111111111111"
	verID := "22222222-2222-4222-8222-222222222222"
	delView := d.ToolView{
		ToolKey: d.SubagentDelegationToolKey, Enabled: true, CurrentVersionID: verID,
		InputSchema: json.RawMessage(d.SubagentDelegationInputSchema), OutputSchema: json.RawMessage(d.SubagentDelegationOutputSchema),
		SideEffect: string(d.SideEffectReadOnly), ApprovalRequired: false, TimeoutSeconds: 60,
	}
	if status := execWithRepo.ToolExecutionStatus(context.Background(), tenantID, delView); status != d.ToolExecutionAvailable {
		t.Fatalf("expected delegate_subagent to be available, got %s", status)
	}
	listView := d.ToolView{
		ToolKey: d.SubagentListToolKey, Enabled: true, CurrentVersionID: verID,
		InputSchema: json.RawMessage(d.SubagentListInputSchema), OutputSchema: json.RawMessage(d.SubagentListOutputSchema),
		SideEffect: string(d.SideEffectReadOnly), ApprovalRequired: false, TimeoutSeconds: 30,
	}
	if status := execWithRepo.ToolExecutionStatus(context.Background(), tenantID, listView); status != d.ToolExecutionAvailable {
		t.Fatalf("expected list_subagents to be available, got %s", status)
	}
	readOnlyView := d.ToolView{
		ToolKey: webResearchToolKey, Enabled: true, CurrentVersionID: verID,
		InputSchema: json.RawMessage(WebResearchInputSchema), OutputSchema: json.RawMessage(WebResearchOutputSchema),
		SideEffect: string(d.SideEffectReadOnly), ApprovalRequired: false, TimeoutSeconds: 30,
	}
	if status := execWithRepo.ToolExecutionStatus(context.Background(), tenantID, readOnlyView); status != d.ToolExecutionAvailable {
		t.Fatalf("expected web_research to be available, got %s", status)
	}
	readOnlyWithApproval := readOnlyView
	readOnlyWithApproval.ApprovalRequired = true
	if status := execWithRepo.ToolExecutionStatus(context.Background(), tenantID, readOnlyWithApproval); status != d.ToolExecutionNotBound {
		t.Fatalf("expected read_only tool with approval_required=true to be not_bound, got %s", status)
	}
	txView := d.ToolView{
		ToolKey: novelChapterDeleteToolKey, Enabled: true, CurrentVersionID: verID,
		InputSchema: json.RawMessage(NovelChapterDeleteInputSchema), OutputSchema: json.RawMessage(NovelChapterDeleteOutputSchema),
		SideEffect: string(d.SideEffectTransactional), ApprovalRequired: true, TimeoutSeconds: 30,
	}
	if status := execWithRepo.ToolExecutionStatus(context.Background(), tenantID, txView); status != d.ToolExecutionAvailable {
		t.Fatalf("expected transactional tool with approval_required=true to be available, got %s", status)
	}
	txNoApproval := txView
	txNoApproval.ApprovalRequired = false
	if status := execWithRepo.ToolExecutionStatus(context.Background(), tenantID, txNoApproval); status != d.ToolExecutionAvailable {
		t.Fatalf("expected transactional tool with approval_required=false to be available, got %s", status)
	}
}

func TestToolExecutor_WebResearchRoutesSearchAndFetchAndPassesRunID(t *testing.T) {
	searchSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"results": []map[string]string{
				{"title": "长安坊市", "content": "百千家似围棋局", "url": "https://example.org/changan"},
			},
		})
	}))
	defer searchSrv.Close()

	fetchSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<html><head><title>考据正文</title></head><body><p>朱雀大街正文</p></body></html>`))
	}))
	defer fetchSrv.Close()

	ex := NewToolExecutorWithWebSearch(nil, WebSearchConfig{SearxngURLs: searchSrv.URL, HTTPClient: searchSrv.Client()})
	ex.fetchRunner = newWebFetchRunner(fetchSrv.Client())

	searchOut, err := ex.runWebResearch(context.Background(), d.ToolCallInput{
		Arguments: json.RawMessage(`{"action":"search","query":"长安","max_results":2}`),
	})
	if err != nil {
		t.Fatalf("web_research search failed: %v", err)
	}
	if searchOut["action"] != "search" {
		t.Fatalf("expected action=search, got %v", searchOut["action"])
	}
	encodedSearch, _ := json.Marshal(searchOut)
	if err := validateToolDocument(json.RawMessage(WebResearchOutputSchema), encodedSearch); err != nil {
		t.Fatalf("web_research search output invalid: %v", err)
	}

	fetchOut, err := ex.runWebResearch(context.Background(), d.ToolCallInput{
		Arguments: json.RawMessage(`{"action":"fetch","url":"` + fetchSrv.URL + `","max_chars":500}`),
	})
	if err != nil {
		t.Fatalf("web_research fetch failed: %v", err)
	}
	if fetchOut["action"] != "fetch" || fetchOut["title"] != "考据正文" {
		t.Fatalf("unexpected web_research fetch output: %+v", fetchOut)
	}
	encodedFetch, _ := json.Marshal(fetchOut)
	if err := validateToolDocument(json.RawMessage(WebResearchOutputSchema), encodedFetch); err != nil {
		t.Fatalf("web_research fetch output invalid: %v", err)
	}
}

type mockNovelWorkspace struct {
	lastScope d.NovelToolScope
	delID     string
	delReason string
}

func (m *mockNovelWorkspace) NovelProject(_ context.Context, sc d.NovelToolScope, _ json.RawMessage) (map[string]any, error) {
	m.lastScope = sc
	return map[string]any{"ok": true, "action": "create", "novel_id": "n1", "bound_to_run": true}, nil
}
func (m *mockNovelWorkspace) NovelChapters(_ context.Context, sc d.NovelToolScope, _ json.RawMessage) (map[string]any, error) {
	m.lastScope = sc
	return map[string]any{"ok": true}, nil
}
func (m *mockNovelWorkspace) NovelChapterDelete(_ context.Context, sc d.NovelToolScope, chapterID, reason string) (map[string]any, error) {
	m.lastScope = sc
	m.delID = chapterID
	m.delReason = reason
	return map[string]any{"ok": true, "chapter_id": chapterID, "deleted": true}, nil
}
func (m *mockNovelWorkspace) NovelOutline(_ context.Context, sc d.NovelToolScope, _ json.RawMessage) (map[string]any, error) {
	m.lastScope = sc
	return map[string]any{"ok": true}, nil
}
func (m *mockNovelWorkspace) NovelWorldview(_ context.Context, sc d.NovelToolScope, _ json.RawMessage) (map[string]any, error) {
	m.lastScope = sc
	return map[string]any{"ok": true}, nil
}
func (m *mockNovelWorkspace) NovelKnowledge(_ context.Context, sc d.NovelToolScope, _ json.RawMessage) (map[string]any, error) {
	m.lastScope = sc
	return map[string]any{"ok": true}, nil
}
func (m *mockNovelWorkspace) NovelGenerateImage(_ context.Context, sc d.NovelToolScope, _ json.RawMessage) (map[string]any, error) {
	m.lastScope = sc
	return map[string]any{"ok": true}, nil
}

func TestToolExecutor_PassesRunIDInNovelToolScope(t *testing.T) {
	ex := NewToolExecutor(nil)
	ws := &mockNovelWorkspace{}
	ex.SetNovelWorkspace(ws)

	in := d.ToolCallInput{
		TenantID:    "11111111-1111-4111-8111-111111111111",
		OwnerUserID: "22222222-2222-4222-8222-222222222222",
		NovelID:     "33333333-3333-4333-8333-333333333333",
		RunID:       "44444444-4444-4444-8444-444444444444",
		Arguments:   json.RawMessage(`{"action":"create","title":"新书"}`),
	}
	if _, err := ex.handlers[novelProjectToolKey].run(context.Background(), in); err != nil {
		t.Fatalf("novel_project handler failed: %v", err)
	}
	if ws.lastScope.RunID != in.RunID || ws.lastScope.NovelID != in.NovelID {
		t.Fatalf("expected scope to carry RunID and NovelID, got %+v", ws.lastScope)
	}

	in.Arguments = json.RawMessage(`{"chapter_id":"55555555-5555-4555-8555-555555555555","reason":"duplicate"}`)
	if _, err := ex.handlers[novelChapterDeleteToolKey].run(context.Background(), in); err != nil {
		t.Fatalf("novel_chapter_delete handler failed: %v", err)
	}
	if ws.delID != "55555555-5555-4555-8555-555555555555" || ws.delReason != "duplicate" || ws.lastScope.RunID != in.RunID {
		t.Fatalf("unexpected novel_chapter_delete forwarding: delID=%q reason=%q scope=%+v", ws.delID, ws.delReason, ws.lastScope)
	}
}

type stubEmptySearchRepo struct {
	d.SearchProviderRepository
}

func (stubEmptySearchRepo) ListEnabledSearchProviders(context.Context, string) ([]d.WebSearchProvider, error) {
	return nil, nil
}

func TestWebSearchRunner_TenantDoesNotFallbackToEnvOrFreeScrapers(t *testing.T) {
	t.Setenv("BOCHA_API_KEYS", "leaked-process-key")
	runner := newWebSearchRunner(WebSearchConfig{
		BochaAPIKeys: "global-cfg-key",
		HTTPClient:   http.DefaultClient,
	})
	runner.repo = stubEmptySearchRepo{}
	provider, items, _, errs := runner.runChain(context.Background(), "11111111-1111-4111-8111-111111111111", "", "test query", 3)
	if provider != "" || len(items) != 0 || len(errs) == 0 {
		t.Fatalf("expected tenant with no DB providers to fail without falling back to env/wikipedia/duckduckgo, got provider=%q items=%d errs=%v", provider, len(items), errs)
	}
}

func TestWebSearchRunner_SSRFGuard(t *testing.T) {
	t.Parallel()

	runner := newWebSearchRunner(WebSearchConfig{})
	for _, blocked := range []string{
		"http://127.0.0.1:8080",
		"http://169.254.169.254/latest/meta-data/",
	} {
		if _, err := runner.searchSearXNG(context.Background(), blocked, "test", 2); err == nil {
			t.Fatalf("expected default webSearchRunner to block SSRF target %s", blocked)
		}
	}
}

func TestValidateWebSearchProvider_SSRF(t *testing.T) {
	t.Parallel()

	blockedURLs := []string{
		"http://127.0.0.1:8080",
		"http://localhost:8080",
		"http://sub.localhost/search",
		"http://169.254.169.254/latest",
		"http://10.0.0.1:8080",
		"http://[::1]:8080",
	}
	for _, rawURL := range blockedURLs {
		if err := d.ValidateWebSearchProvider(d.SearchProviderSearXNG, "SearXNG", rawURL, 1, false); err == nil {
			t.Fatalf("expected ValidateWebSearchProvider to reject SSRF URL %q", rawURL)
		}
	}
	if err := d.ValidateWebSearchProvider(d.SearchProviderSearXNG, "SearXNG", "https://searx.example.com", 1, false); err != nil {
		t.Fatalf("expected public URL to pass validation, got %v", err)
	}
}

func TestIsDevFakeIPAllowed(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	if !isDevFakeIPAllowed() {
		t.Fatal("expected isDevFakeIPAllowed() = true when APP_ENV=development")
	}
	t.Setenv("APP_ENV", "production")
	if isDevFakeIPAllowed() {
		t.Fatal("expected isDevFakeIPAllowed() = false when APP_ENV=production")
	}
	t.Setenv("APP_ENV", "")
	if isDevFakeIPAllowed() {
		t.Fatal("expected isDevFakeIPAllowed() = false when APP_ENV is empty")
	}
}

func TestCompactWebSearchItems_CapsTitleAndSnippetWithoutCorruptingURL(t *testing.T) {
	longTitle := strings.Repeat("青云门七脉通天峰", 30)
	longSnippet := strings.Repeat("太极玄清道分玉清上清太清三境，\n\t历代掌门居通天峰玉清殿。", 80)
	longURL := "https://example.org/very/long/path/" + strings.Repeat("segment/", 20) + "?q=1"

	items := compactWebSearchItems([]webSearchResultItem{
		{Title: longTitle, Snippet: longSnippet, URL: "  " + longURL + "  "},
	})
	if len(items) != 1 {
		t.Fatalf("expected 1 item, got %d", len(items))
	}
	if len([]rune(items[0].Title)) > maxWebSearchTitleRunes {
		t.Fatalf("expected Title <= %d runes, got %d", maxWebSearchTitleRunes, len([]rune(items[0].Title)))
	}
	if len([]rune(items[0].Snippet)) > maxWebSearchSnippetRunes {
		t.Fatalf("expected Snippet <= %d runes, got %d", maxWebSearchSnippetRunes, len([]rune(items[0].Snippet)))
	}
	if strings.Contains(items[0].Snippet, "\n") || strings.Contains(items[0].Snippet, "\t") {
		t.Fatalf("expected whitespace collapsed in Snippet, got %q", items[0].Snippet)
	}
	if items[0].URL != longURL {
		t.Fatalf("expected URL preserved intact, got %q want %q", items[0].URL, longURL)
	}
}

func TestBuildWebSearchOutput_UniformlyTruncatesOversizedSnippets(t *testing.T) {
	t.Parallel()

	out := buildWebSearchOutput("天音寺 大梵般若", "bocha", []webSearchResultItem{
		{
			Title:   strings.Repeat("标", maxWebSearchTitleRunes+40),
			Snippet: strings.Repeat("段", maxWebSearchSnippetRunes+200),
			URL:     "https://example.org/item/1",
		},
	})
	rawResults, ok := out["results"].([]map[string]any)
	if !ok || len(rawResults) != 1 {
		t.Fatalf("expected 1 formatted search item, got %#v", out["results"])
	}
	title, _ := rawResults[0]["title"].(string)
	snippet, _ := rawResults[0]["snippet"].(string)
	if len([]rune(title)) > maxWebSearchTitleRunes {
		t.Fatalf("expected title <= %d runes, got %d", maxWebSearchTitleRunes, len([]rune(title)))
	}
	if len([]rune(snippet)) > maxWebSearchSnippetRunes {
		t.Fatalf("expected snippet <= %d runes, got %d", maxWebSearchSnippetRunes, len([]rune(snippet)))
	}
}
