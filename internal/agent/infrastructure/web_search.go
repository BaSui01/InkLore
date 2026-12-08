package infrastructure

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const (
	webSearchToolKey      = "web_search"
	WebSearchInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"query":{"type":"string","minLength":1,"maxLength":500},"max_results":{"type":"integer","minimum":1,"maximum":10}},"required":["query"]}`
	WebSearchOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"query":{"type":"string"},"provider":{"type":"string"},"results":{"type":"array","items":{"type":"object","additionalProperties":false,"properties":{"title":{"type":"string"},"snippet":{"type":"string"},"url":{"type":"string"}},"required":["title","snippet","url"]}}},"required":["query","provider","results"]}`
)

// WebSearchConfig configures external web search providers for the builtin web_search tool.
type WebSearchConfig struct {
	SearxngURLs      string
	TavilyAPIKeys    string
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
}

func newWebSearchRunner(cfg WebSearchConfig) *webSearchRunner {
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 12 * time.Second}
	}
	return &webSearchRunner{cfg: cfg, client: client}
}

func (r *webSearchRunner) Execute(ctx context.Context, rawArgs json.RawMessage) (map[string]any, error) {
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

	var errs []string

	// 1. SearXNG (supports comma-separated failover endpoints)
	for _, endpoint := range splitCSV(firstNonEmpty(r.cfg.SearxngURLs, os.Getenv("SEARXNG_URLS"), os.Getenv("SEARXNG_URL"))) {
		items, err := r.searchSearXNG(ctx, endpoint, query, maxResults)
		if err == nil && len(items) > 0 {
			return buildWebSearchOutput(query, "searxng", items), nil
		}
		if err != nil {
			errs = append(errs, "searxng: "+err.Error())
		}
	}

	// 2. Tavily API
	for _, key := range splitCSV(firstNonEmpty(r.cfg.TavilyAPIKeys, os.Getenv("TAVILY_API_KEYS"), os.Getenv("TAVILY_API_KEY"))) {
		items, err := r.searchTavily(ctx, key, query, maxResults)
		if err == nil && len(items) > 0 {
			return buildWebSearchOutput(query, "tavily", items), nil
		}
		if err != nil {
			errs = append(errs, "tavily: "+err.Error())
		}
	}

	// 3. Firecrawl Search API
	firecrawlBase := firstNonEmpty(r.cfg.FirecrawlBaseURL, os.Getenv("FIRECRAWL_BASE_URL"), "https://api.firecrawl.dev/v1")
	for _, key := range splitCSV(firstNonEmpty(r.cfg.FirecrawlAPIKeys, os.Getenv("FIRECRAWL_API_KEYS"), os.Getenv("FIRECRAWL_API_KEY"))) {
		items, err := r.searchFirecrawl(ctx, firecrawlBase, key, query, maxResults)
		if err == nil && len(items) > 0 {
			return buildWebSearchOutput(query, "firecrawl", items), nil
		}
		if err != nil {
			errs = append(errs, "firecrawl: "+err.Error())
		}
	}

	// 4. DuckDuckGo Instant Answer fallback (zero-key)
	items, err := r.searchDuckDuckGo(ctx, query, maxResults)
	if err == nil && len(items) > 0 {
		return buildWebSearchOutput(query, "duckduckgo", items), nil
	}
	if err != nil {
		errs = append(errs, "duckduckgo: "+err.Error())
	}

	if len(errs) == 0 {
		return nil, fmt.Errorf("web_search: no search results returned for %q", query)
	}
	return nil, fmt.Errorf("web_search: all providers failed (%s)", strings.Join(errs, "; "))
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

func (r *webSearchRunner) searchTavily(ctx context.Context, apiKey, query string, maxResults int) ([]webSearchResultItem, error) {
	body, err := json.Marshal(map[string]any{
		"api_key":      apiKey,
		"query":        query,
		"max_results":  maxResults,
		"search_depth": "basic",
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.tavily.com/search", bytes.NewReader(body))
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

func buildWebSearchOutput(query, provider string, items []webSearchResultItem) map[string]any {
	results := make([]map[string]any, 0, len(items))
	for _, item := range items {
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
