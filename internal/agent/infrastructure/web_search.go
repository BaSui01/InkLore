package infrastructure

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/scope"
)

const (
	webSearchToolKey         = "web_search"
	WebSearchInputSchema     = `{"type":"object","additionalProperties":false,"properties":{"query":{"type":"string","minLength":1,"maxLength":500},"max_results":{"type":"integer","minimum":1,"maximum":10}},"required":["query"]}`
	WebSearchOutputSchema    = `{"type":"object","additionalProperties":false,"properties":{"query":{"type":"string"},"provider":{"type":"string"},"results":{"type":"array","items":{"type":"object","additionalProperties":false,"properties":{"title":{"type":"string"},"snippet":{"type":"string"},"url":{"type":"string"}},"required":["title","snippet","url"]}}},"required":["query","provider","results"]}`
	maxWebSearchTitleRunes   = 120
	maxWebSearchSnippetRunes = 450
)

var wikiHTMLTagRe = regexp.MustCompile(`<[^>]+>`)

// WebSearchConfig configures external web search providers for the builtin web_search tool.
type WebSearchConfig struct {
	BochaAPIKeys     string
	SearxngURLs      string
	TavilyAPIKeys    string
	ExaAPIKeys       string
	AnySearchAPIKeys string
	JinaAPIKeys      string
	SerperAPIKeys    string
	BraveAPIKeys     string
	FirecrawlAPIKeys string
	FirecrawlBaseURL string
	HTTPClient       *http.Client
}

type webSearchResultItem struct {
	Title   string `json:"title"`
	Snippet string `json:"snippet"`
	URL     string `json:"url"`
}

type webSearchRunner struct {
	cfg    WebSearchConfig
	client *http.Client
	repo   d.SearchProviderRepository
}

func isDevFakeIPAllowed() bool {
	return strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "development")
}

func newWebSearchRunner(cfg WebSearchConfig) *webSearchRunner {
	client := cfg.HTTPClient
	if client == nil {
		client = httpguard.NewClient(httpguard.Policy{
			Timeout:          12 * time.Second,
			MaxRedirects:     3,
			MaxResponseBytes: 2 << 20,
			DisableProxy:     true,
			AllowFakeIP:      isDevFakeIPAllowed(),
		})
	}
	return &webSearchRunner{cfg: cfg, client: client}
}

func (r *webSearchRunner) SetProviderRepo(repo d.SearchProviderRepository) {
	if r != nil {
		r.repo = repo
	}
}

func (r *webSearchRunner) Execute(ctx context.Context, rawArgs json.RawMessage) (map[string]any, error) {
	return r.ExecuteWithTenant(ctx, "", rawArgs)
}

func (r *webSearchRunner) ExecuteWithTenant(ctx context.Context, tenantID string, rawArgs json.RawMessage) (map[string]any, error) {
	var args struct {
		Query      string `json:"query"`
		MaxResults int    `json:"max_results"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return nil, fmt.Errorf("web_search: invalid arguments: %w", err)
	}
	query := strings.TrimSpace(args.Query)
	if query == "" {
		return nil, errors.New("web_search: query must not be empty")
	}
	maxResults := args.MaxResults
	if maxResults <= 0 {
		maxResults = 5
	}
	if maxResults > 10 {
		maxResults = 10
	}

	provider, items, _, errs := r.runChain(ctx, tenantID, "", query, maxResults)
	if len(items) > 0 {
		items = compactWebSearchItems(items)
		return buildWebSearchOutput(query, provider, items), nil
	}
	if len(errs) == 0 {
		return nil, fmt.Errorf("web_search: no search results returned for %q", query)
	}
	return nil, fmt.Errorf("web_search: all providers failed (%s)", strings.Join(errs, "; "))
}

// TestWebSearch executes a live search diagnostic against either a specific DB provider or the full failover chain.
func (r *webSearchRunner) TestWebSearch(ctx context.Context, tenantID, providerID, query string, maxResults int) (*d.WebSearchTestResult, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return nil, d.ErrValidationFailed(map[string]any{"reason": "query is required"})
	}
	if maxResults <= 0 {
		maxResults = 5
	}
	if maxResults > 10 {
		maxResults = 10
	}
	start := time.Now()
	matched, items, attempts, errs := r.runChain(ctx, tenantID, strings.TrimSpace(providerID), q, maxResults)
	items = compactWebSearchItems(items)
	latency := time.Since(start).Milliseconds()

	outItems := make([]d.WebSearchResultItem, 0, len(items))
	for _, it := range items {
		outItems = append(outItems, d.WebSearchResultItem{
			Title:   it.Title,
			Snippet: it.Snippet,
			URL:     it.URL,
		})
	}
	if attempts == nil {
		attempts = []d.WebSearchTestAttempt{}
	}
	res := &d.WebSearchTestResult{
		OK:        len(outItems) > 0,
		Query:     q,
		Provider:  matched,
		LatencyMS: latency,
		Results:   outItems,
		Attempts:  attempts,
	}
	if !res.OK {
		if len(errs) > 0 {
			res.Error = strings.Join(errs, "; ")
		} else {
			res.Error = "no search results returned"
		}
	}
	return res, nil
}

func (r *webSearchRunner) runChain(ctx context.Context, tenantID, specificProviderID, query string, maxResults int) (string, []webSearchResultItem, []d.WebSearchTestAttempt, []string) {
	var (
		attempts []d.WebSearchTestAttempt
		errs     []string
	)
	recordAttempt := func(pType, title string, count int, err error) {
		att := d.WebSearchTestAttempt{
			ProviderType: pType,
			Title:        title,
			OK:           err == nil && count > 0,
			ResultCount:  count,
		}
		if err != nil {
			att.Error = err.Error()
			errs = append(errs, pType+": "+err.Error())
		}
		attempts = append(attempts, att)
	}

	// 1. Specific DB provider test mode
	if specificProviderID != "" {
		if r.repo == nil || !scope.ValidID(tenantID) {
			err := errors.New("search provider repository unavailable")
			recordAttempt("db", specificProviderID, 0, err)
			return "", nil, attempts, errs
		}
		srv, err := r.repo.GetSearchProvider(ctx, tenantID, specificProviderID)
		if err != nil || srv == nil {
			if err == nil {
				err = errors.New("search provider not found")
			}
			recordAttempt("db", specificProviderID, 0, err)
			return "", nil, attempts, errs
		}
		items, okProvider := r.tryDBProvider(ctx, tenantID, *srv, query, maxResults, recordAttempt)
		if len(items) > 0 {
			return okProvider, items, attempts, errs
		}
		return "", nil, attempts, errs
	}

	// 2. Tenant-configured encrypted DB providers (priority ASC, multi-key rotation)
	// Multi-tenant requests strictly use tenant-configured DB providers with no implicit fallback
	// to global process env vars or external free scrapers.
	if r.repo != nil && scope.ValidID(tenantID) {
		providers, err := r.repo.ListEnabledSearchProviders(ctx, tenantID)
		if err != nil {
			errs = append(errs, "db_providers: "+err.Error())
			return "", nil, attempts, errs
		}
		if len(providers) == 0 {
			errs = append(errs, "no enabled search providers configured for tenant")
			return "", nil, attempts, errs
		}
		for _, srv := range providers {
			if items, okProvider := r.tryDBProvider(ctx, tenantID, srv, query, maxResults, recordAttempt); len(items) > 0 {
				return okProvider, items, attempts, errs
			}
		}
		return "", nil, attempts, errs
	}

	// 3. Explicit runner config providers (for standalone/non-tenant test or explicit deployment config)
	type cfgSpec struct {
		providerType string
		keys         []string
		baseURL      string
	}
	firecrawlBase := firstNonEmpty(r.cfg.FirecrawlBaseURL, "https://api.firecrawl.dev/v1")
	cfgSpecs := []cfgSpec{
		{d.SearchProviderBocha, splitCSV(r.cfg.BochaAPIKeys), ""},
		{d.SearchProviderTavily, splitCSV(r.cfg.TavilyAPIKeys), ""},
		{d.SearchProviderExa, splitCSV(r.cfg.ExaAPIKeys), ""},
		{d.SearchProviderAnySearch, splitCSV(r.cfg.AnySearchAPIKeys), ""},
		{d.SearchProviderJina, splitCSV(r.cfg.JinaAPIKeys), ""},
		{d.SearchProviderSerper, splitCSV(r.cfg.SerperAPIKeys), ""},
		{d.SearchProviderBrave, splitCSV(r.cfg.BraveAPIKeys), ""},
		{d.SearchProviderFirecrawl, splitCSV(r.cfg.FirecrawlAPIKeys), firecrawlBase},
	}
	for _, spec := range cfgSpecs {
		for idx, key := range spec.keys {
			items, err := r.dispatchProvider(ctx, spec.providerType, spec.baseURL, key, query, maxResults)
			recordAttempt(spec.providerType, fmt.Sprintf("cfg:%s#%d", spec.providerType, idx+1), len(items), err)
			if err == nil && len(items) > 0 {
				return spec.providerType, items, attempts, errs
			}
		}
	}
	for idx, endpoint := range splitCSV(r.cfg.SearxngURLs) {
		items, err := r.searchSearXNG(ctx, endpoint, query, maxResults)
		recordAttempt(d.SearchProviderSearXNG, fmt.Sprintf("cfg:searxng#%d", idx+1), len(items), err)
		if err == nil && len(items) > 0 {
			return d.SearchProviderSearXNG, items, attempts, errs
		}
	}

	return "", nil, attempts, errs
}

func (r *webSearchRunner) tryDBProvider(
	ctx context.Context,
	tenantID string,
	srv d.WebSearchProvider,
	query string,
	maxResults int,
	record func(pType, title string, count int, err error),
) ([]webSearchResultItem, string) {
	if srv.ProviderType == d.SearchProviderSearXNG {
		items, err := r.searchSearXNG(ctx, srv.BaseURL, query, maxResults)
		record(srv.ProviderType, srv.Title, len(items), err)
		if err == nil && len(items) > 0 {
			return items, srv.ProviderType
		}
		return nil, ""
	}
	keys, err := UnsealSearchAPIKeys(tenantID, srv.EncryptedAPIKeys)
	if err != nil {
		record(srv.ProviderType, srv.Title, 0, err)
		return nil, ""
	}
	if len(keys) == 0 {
		record(srv.ProviderType, srv.Title, 0, errors.New("no API keys stored"))
		return nil, ""
	}
	for idx, key := range keys {
		label := srv.Title
		if len(keys) > 1 {
			label = fmt.Sprintf("%s (key #%d)", srv.Title, idx+1)
		}
		items, err := r.dispatchProvider(ctx, srv.ProviderType, srv.BaseURL, key, query, maxResults)
		record(srv.ProviderType, label, len(items), err)
		if err == nil && len(items) > 0 {
			return items, srv.ProviderType
		}
	}
	return nil, ""
}

func (r *webSearchRunner) dispatchProvider(ctx context.Context, providerType, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	switch strings.ToLower(strings.TrimSpace(providerType)) {
	case d.SearchProviderBocha:
		return r.searchBocha(ctx, baseURL, apiKey, query, maxResults)
	case d.SearchProviderTavily:
		return r.searchTavily(ctx, baseURL, apiKey, query, maxResults)
	case d.SearchProviderExa:
		return r.searchExa(ctx, baseURL, apiKey, query, maxResults)
	case d.SearchProviderAnySearch:
		return r.searchAnySearch(ctx, baseURL, apiKey, query, maxResults)
	case d.SearchProviderJina:
		return r.searchJina(ctx, baseURL, apiKey, query, maxResults)
	case d.SearchProviderSerper:
		return r.searchSerper(ctx, baseURL, apiKey, query, maxResults)
	case d.SearchProviderBrave:
		return r.searchBrave(ctx, baseURL, apiKey, query, maxResults)
	case d.SearchProviderFirecrawl:
		return r.searchFirecrawl(ctx, firstNonEmpty(baseURL, "https://api.firecrawl.dev/v1"), apiKey, query, maxResults)
	case d.SearchProviderSearXNG:
		return r.searchSearXNG(ctx, baseURL, query, maxResults)
	default:
		return nil, fmt.Errorf("unsupported search provider %q", providerType)
	}
}

func (r *webSearchRunner) searchBocha(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	endpoint := strings.TrimRight(firstNonEmpty(baseURL, "https://api.bochaai.com"), "/")
	if !strings.HasSuffix(endpoint, "/web-search") {
		if strings.HasSuffix(endpoint, "/v1") {
			endpoint += "/web-search"
		} else {
			endpoint += "/v1/web-search"
		}
	}
	body, err := json.Marshal(map[string]any{
		"query":   query,
		"summary": true,
		"count":   maxResults,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Data struct {
			WebPages struct {
				Value []struct {
					Name    string `json:"name"`
					Snippet string `json:"snippet"`
					Summary string `json:"summary"`
					URL     string `json:"url"`
				} `json:"value"`
			} `json:"webPages"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, it := range data.Data.WebPages.Value {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(it.URL) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   strings.TrimSpace(it.Name),
			Snippet: firstNonEmpty(it.Summary, it.Snippet),
			URL:     strings.TrimSpace(it.URL),
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchSearXNG(ctx context.Context, endpoint, query string, maxResults int) ([]webSearchResultItem, error) {
	reqURL := fmt.Sprintf("%s/search?q=%s&format=json&language=zh-CN", strings.TrimRight(endpoint, "/"), url.QueryEscape(query))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "InkLore/1.0")
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Results []struct {
			Title   string `json:"title"`
			Content string `json:"content"`
			URL     string `json:"url"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range data.Results {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(item.URL) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   strings.TrimSpace(item.Title),
			Snippet: strings.TrimSpace(item.Content),
			URL:     strings.TrimSpace(item.URL),
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchTavily(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	endpoint := strings.TrimRight(firstNonEmpty(baseURL, "https://api.tavily.com"), "/")
	if !strings.HasSuffix(endpoint, "/search") {
		endpoint += "/search"
	}
	body, err := json.Marshal(map[string]any{
		"api_key":      apiKey,
		"query":        query,
		"max_results":  maxResults,
		"search_depth": "basic",
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Results []struct {
			Title   string `json:"title"`
			Content string `json:"content"`
			URL     string `json:"url"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range data.Results {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(item.URL) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   strings.TrimSpace(item.Title),
			Snippet: strings.TrimSpace(item.Content),
			URL:     strings.TrimSpace(item.URL),
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchExa(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	endpoint := strings.TrimRight(firstNonEmpty(baseURL, "https://api.exa.ai"), "/")
	if !strings.HasSuffix(endpoint, "/search") {
		endpoint += "/search"
	}
	body, err := json.Marshal(map[string]any{
		"query":      query,
		"numResults": maxResults,
		"contents": map[string]any{
			"text": map[string]any{"maxCharacters": 500},
		},
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", apiKey)
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Results []struct {
			Title string `json:"title"`
			Text  string `json:"text"`
			URL   string `json:"url"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range data.Results {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(item.URL) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   firstNonEmpty(item.Title, item.URL),
			Snippet: strings.TrimSpace(item.Text),
			URL:     strings.TrimSpace(item.URL),
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchSerper(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	endpoint := strings.TrimRight(firstNonEmpty(baseURL, "https://google.serper.dev"), "/")
	if !strings.HasSuffix(endpoint, "/search") {
		endpoint += "/search"
	}
	body, err := json.Marshal(map[string]any{
		"q":   query,
		"num": maxResults,
		"hl":  "zh-cn",
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-API-KEY", apiKey)
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Organic []struct {
			Title   string `json:"title"`
			Snippet string `json:"snippet"`
			Link    string `json:"link"`
		} `json:"organic"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range data.Organic {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(item.Link) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   strings.TrimSpace(item.Title),
			Snippet: strings.TrimSpace(item.Snippet),
			URL:     strings.TrimSpace(item.Link),
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchBrave(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	endpoint := strings.TrimRight(firstNonEmpty(baseURL, "https://api.search.brave.com"), "/")
	if !strings.HasSuffix(endpoint, "/search") {
		if strings.HasSuffix(endpoint, "/res/v1/web") {
			endpoint += "/search"
		} else {
			endpoint += "/res/v1/web/search"
		}
	}
	reqURL := fmt.Sprintf("%s?q=%s&count=%d", endpoint, url.QueryEscape(query), maxResults)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-Subscription-Token", apiKey)
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Web struct {
			Results []struct {
				Title       string `json:"title"`
				Description string `json:"description"`
				URL         string `json:"url"`
			} `json:"results"`
		} `json:"web"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range data.Web.Results {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(item.URL) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   strings.TrimSpace(item.Title),
			Snippet: strings.TrimSpace(item.Description),
			URL:     strings.TrimSpace(item.URL),
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchFirecrawl(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	body, err := json.Marshal(map[string]any{
		"query": query,
		"limit": maxResults,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(baseURL, "/")+"/search", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Data []struct {
			Title       string `json:"title"`
			Description string `json:"description"`
			URL         string `json:"url"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range data.Data {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(item.URL) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   strings.TrimSpace(item.Title),
			Snippet: strings.TrimSpace(item.Description),
			URL:     strings.TrimSpace(item.URL),
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchAnySearch(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	endpoint := strings.TrimRight(firstNonEmpty(baseURL, "https://api.anysearch.com/v1/search"), "/")
	if !strings.HasSuffix(endpoint, "/search") {
		if strings.HasSuffix(endpoint, "/v1") {
			endpoint += "/search"
		} else {
			endpoint += "/v1/search"
		}
	}
	body, err := json.Marshal(map[string]any{
		"query":       query,
		"max_results": maxResults,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if strings.TrimSpace(apiKey) != "" {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(apiKey))
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	type anySearchEntry struct {
		Title       string `json:"title"`
		Snippet     string `json:"snippet"`
		Description string `json:"description"`
		Content     string `json:"content"`
		URL         string `json:"url"`
	}
	var payload struct {
		Data struct {
			Results []anySearchEntry `json:"results"`
		} `json:"data"`
		Results []anySearchEntry `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload); err != nil {
		return nil, err
	}
	rawEntries := payload.Data.Results
	if len(rawEntries) == 0 {
		rawEntries = payload.Results
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range rawEntries {
		if len(items) >= maxResults {
			break
		}
		targetURL := strings.TrimSpace(item.URL)
		if targetURL == "" {
			continue
		}
		snippet, _ := truncateRunes(strings.TrimSpace(firstNonEmpty(item.Snippet, item.Description, item.Content)), 500)
		items = append(items, webSearchResultItem{
			Title:   firstNonEmpty(strings.TrimSpace(item.Title), targetURL),
			Snippet: snippet,
			URL:     targetURL,
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchJina(ctx context.Context, baseURL, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	endpointBase := strings.TrimRight(firstNonEmpty(baseURL, "https://s.jina.ai"), "/")
	reqURL := endpointBase + "/?q=" + url.QueryEscape(query)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if strings.TrimSpace(apiKey) != "" {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(apiKey))
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var payload struct {
		Data []struct {
			Title       string `json:"title"`
			URL         string `json:"url"`
			Description string `json:"description"`
			Content     string `json:"content"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&payload); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, item := range payload.Data {
		if len(items) >= maxResults {
			break
		}
		targetURL := strings.TrimSpace(item.URL)
		if targetURL == "" {
			continue
		}
		snippet, _ := truncateRunes(strings.TrimSpace(firstNonEmpty(item.Description, item.Content)), 500)
		items = append(items, webSearchResultItem{
			Title:   firstNonEmpty(strings.TrimSpace(item.Title), targetURL),
			Snippet: snippet,
			URL:     targetURL,
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchWikipedia(ctx context.Context, query string, maxResults int) ([]webSearchResultItem, error) {
	lang := "zh"
	if !containsHan(query) {
		lang = "en"
	}
	items, err := r.searchWikipediaLang(ctx, lang, query, maxResults)
	if (err != nil || len(items) == 0) && lang != "en" {
		itemsEn, errEn := r.searchWikipediaLang(ctx, "en", query, maxResults)
		if errEn == nil && len(itemsEn) > 0 {
			return itemsEn, nil
		}
	}
	return items, err
}

func (r *webSearchRunner) searchWikipediaLang(ctx context.Context, lang, query string, maxResults int) ([]webSearchResultItem, error) {
	reqURL := fmt.Sprintf("https://%s.wikipedia.org/w/api.php?action=query&list=search&srsearch=%s&format=json&utf8=1&srlimit=%d",
		lang, url.QueryEscape(query), maxResults)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "InkLore/1.0")
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Query struct {
			Search []struct {
				Title   string `json:"title"`
				Snippet string `json:"snippet"`
			} `json:"search"`
		} `json:"query"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	for _, s := range data.Query.Search {
		if len(items) >= maxResults {
			break
		}
		title := strings.TrimSpace(s.Title)
		if title == "" {
			continue
		}
		snippet := strings.TrimSpace(html.UnescapeString(wikiHTMLTagRe.ReplaceAllString(s.Snippet, "")))
		pageURL := fmt.Sprintf("https://%s.wikipedia.org/wiki/%s", lang, url.PathEscape(strings.ReplaceAll(title, " ", "_")))
		items = append(items, webSearchResultItem{
			Title:   title,
			Snippet: snippet,
			URL:     pageURL,
		})
	}
	return items, nil
}

func (r *webSearchRunner) searchDuckDuckGo(ctx context.Context, query string, maxResults int) ([]webSearchResultItem, error) {
	reqURL := fmt.Sprintf("https://api.duckduckgo.com/?q=%s&format=json&no_html=1&skip_disambig=1", url.QueryEscape(query))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "InkLore/1.0")
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var data struct {
		Heading       string `json:"Heading"`
		AbstractText  string `json:"AbstractText"`
		AbstractURL   string `json:"AbstractURL"`
		RelatedTopics []struct {
			Text     string `json:"Text"`
			FirstURL string `json:"FirstURL"`
		} `json:"RelatedTopics"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data); err != nil {
		return nil, err
	}
	items := make([]webSearchResultItem, 0, maxResults)
	if strings.TrimSpace(data.AbstractText) != "" && strings.TrimSpace(data.AbstractURL) != "" {
		items = append(items, webSearchResultItem{
			Title:   firstNonEmpty(data.Heading, query),
			Snippet: strings.TrimSpace(data.AbstractText),
			URL:     strings.TrimSpace(data.AbstractURL),
		})
	}
	for _, rt := range data.RelatedTopics {
		if len(items) >= maxResults {
			break
		}
		if strings.TrimSpace(rt.Text) == "" || strings.TrimSpace(rt.FirstURL) == "" {
			continue
		}
		items = append(items, webSearchResultItem{
			Title:   strings.TrimSpace(rt.Text),
			Snippet: strings.TrimSpace(rt.Text),
			URL:     strings.TrimSpace(rt.FirstURL),
		})
	}
	return items, nil
}

func containsHan(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func compactWebSearchItems(items []webSearchResultItem) []webSearchResultItem {
	if len(items) == 0 {
		return items
	}
	out := make([]webSearchResultItem, 0, len(items))
	for _, it := range items {
		out = append(out, webSearchResultItem{
			Title:   truncateCollapsedRunes(it.Title, maxWebSearchTitleRunes),
			Snippet: truncateCollapsedRunes(it.Snippet, maxWebSearchSnippetRunes),
			URL:     strings.TrimSpace(it.URL),
		})
	}
	return out
}

func truncateCollapsedRunes(s string, maxRunes int) string {
	collapsed := strings.Join(strings.Fields(s), " ")
	if maxRunes <= 0 || collapsed == "" {
		return collapsed
	}
	runes := []rune(collapsed)
	if len(runes) <= maxRunes {
		return collapsed
	}
	if maxRunes <= 1 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-1]) + "…"
}

func buildWebSearchOutput(query, provider string, items []webSearchResultItem) map[string]any {
	compacted := compactWebSearchItems(items)
	results := make([]map[string]any, 0, len(compacted))
	for _, item := range compacted {
		results = append(results, map[string]any{
			"title":   item.Title,
			"snippet": item.Snippet,
			"url":     item.URL,
		})
	}
	return map[string]any{
		"query":    query,
		"provider": provider,
		"results":  results,
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func splitCSV(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
