package infrastructure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"InkLore/internal/platform/httpguard"
)

const (
	webFetchToolKey      = "web_fetch"
	WebFetchInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"url":{"type":"string","minLength":8,"maxLength":2048},"max_chars":{"type":"integer","minimum":200,"maximum":12000}},"required":["url"]}`
	WebFetchOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"url":{"type":"string"},"title":{"type":"string"},"content":{"type":"string"},"truncated":{"type":"boolean"}},"required":["url","title","content","truncated"]}`
)

var (
	fetchTitleRe    = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	fetchStripBlock = []*regexp.Regexp{
		regexp.MustCompile(`(?is)<script[^>]*>.*?</script>`),
		regexp.MustCompile(`(?is)<style[^>]*>.*?</style>`),
		regexp.MustCompile(`(?is)<noscript[^>]*>.*?</noscript>`),
		regexp.MustCompile(`(?is)<svg[^>]*>.*?</svg>`),
		regexp.MustCompile(`(?is)<template[^>]*>.*?</template>`),
	}
	fetchCommentRe = regexp.MustCompile(`(?s)<!--.*?-->`)
	fetchTagRe     = regexp.MustCompile(`<[^>]+>`)
	fetchSpaceRe   = regexp.MustCompile(`[ \t\r\n]+`)
)

type webFetchRunner struct {
	client *http.Client
}

func newWebFetchRunner(client *http.Client) *webFetchRunner {
	if client == nil {
		client = httpguard.NewClient(httpguard.Policy{
			Timeout:          15 * time.Second,
			MaxRedirects:     5,
			MaxResponseBytes: 2 << 20,
			DisableProxy:     true,
			AllowFakeIP:      isDevFakeIPAllowed(),
		})
	}
	return &webFetchRunner{client: client}
}

func (r *webFetchRunner) Execute(ctx context.Context, rawArgs json.RawMessage) (map[string]any, error) {
	var args struct {
		URL      string `json:"url"`
		MaxChars int    `json:"max_chars"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return nil, fmt.Errorf("web_fetch: invalid arguments: %w", err)
	}
	targetURL := strings.TrimSpace(args.URL)
	if targetURL == "" {
		return nil, errors.New("web_fetch: url is required")
	}
	if !strings.HasPrefix(targetURL, "http://") && !strings.HasPrefix(targetURL, "https://") {
		return nil, errors.New("web_fetch: url must start with http:// or https://")
	}
	maxChars := args.MaxChars
	if maxChars <= 0 {
		maxChars = 4000
	}
	if maxChars > 12000 {
		maxChars = 12000
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, fmt.Errorf("web_fetch: invalid url: %w", err)
	}
	req.Header.Set("User-Agent", "InkLore/1.0")
	req.Header.Set("Accept", "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.1")

	resp, err := r.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("web_fetch: request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("web_fetch: upstream returned status %d", resp.StatusCode)
	}
	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if ct != "" && !strings.Contains(ct, "text/") && !strings.Contains(ct, "html") && !strings.Contains(ct, "json") && !strings.Contains(ct, "xml") {
		return nil, fmt.Errorf("web_fetch: unsupported content-type %q", ct)
	}

	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, fmt.Errorf("web_fetch: read failed: %w", err)
	}

	rawStr := string(rawBody)
	title := extractHTMLTitle(rawStr)
	clean := extractReadableText(rawStr, strings.Contains(ct, "html") || strings.Contains(strings.ToLower(rawStr), "<html"))

	content, truncated := truncateRunes(clean, maxChars)
	finalURL := targetURL
	if resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL.String()
	}

	return map[string]any{
		"url":       finalURL,
		"title":     title,
		"content":   content,
		"truncated": truncated,
	}, nil
}

func extractHTMLTitle(raw string) string {
	m := fetchTitleRe.FindStringSubmatch(raw)
	if len(m) < 2 {
		return ""
	}
	cleaned := html.UnescapeString(fetchTagRe.ReplaceAllString(m[1], ""))
	cleaned = strings.TrimSpace(fetchSpaceRe.ReplaceAllString(cleaned, " "))
	out, _ := truncateRunes(cleaned, 200)
	return out
}

func extractReadableText(raw string, isHTML bool) string {
	text := raw
	if isHTML {
		text = fetchCommentRe.ReplaceAllString(text, " ")
		for _, re := range fetchStripBlock {
			text = re.ReplaceAllString(text, " ")
		}
		text = fetchTagRe.ReplaceAllString(text, " ")
		text = html.UnescapeString(text)
	}
	return strings.TrimSpace(fetchSpaceRe.ReplaceAllString(text, " "))
}

func truncateRunes(s string, maxRunes int) (string, bool) {
	if maxRunes <= 0 {
		return "", s != ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s, false
	}
	return string(runes[:maxRunes]), true
}
