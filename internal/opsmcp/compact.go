package opsmcp

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

const (
	defaultCompactValueChars = 240
	defaultMaxOutputChars    = 16000
	hardMaxOutputChars       = 64000
)

type compactOptions struct {
	Compact       bool
	Fields        []string
	MaxItems      int
	MaxValueChars int
	MaxChars      int
}

func parseCompactOptions(args map[string]any, defaultCompact bool) compactOptions {
	maxChars := intArg(args, "max_chars", defaultMaxOutputChars)
	if maxChars <= 0 {
		maxChars = defaultMaxOutputChars
	}
	if maxChars > hardMaxOutputChars {
		maxChars = hardMaxOutputChars
	}
	maxItems := intArg(args, "max_items", 0)
	if maxItems < 0 {
		maxItems = 0
	}
	return compactOptions{
		Compact:       boolArg(args, "compact", defaultCompact),
		Fields:        stringSliceArg(args, "fields"),
		MaxItems:      maxItems,
		MaxValueChars: defaultCompactValueChars,
		MaxChars:      maxChars,
	}
}

func stringSliceArg(m map[string]any, key string) []string {
	raw, ok := m[key].([]any)
	if !ok || len(raw) == 0 {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if s, ok := item.(string); ok {
			if trimmed := strings.TrimSpace(s); trimmed != "" {
				out = append(out, trimmed)
			}
		}
	}
	return out
}

// shapeResponse applies field projection, compacting, item caps, and max_chars bounding
// to save LLM context while preserving structured output.
func shapeResponse(raw string, opts compactOptions) (string, any) {
	var parsed any
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return boundText(raw, opts.MaxChars), nil
	}
	shaped := applyShape(parsed, opts)
	b, err := json.Marshal(shaped)
	if err != nil {
		return boundText(raw, opts.MaxChars), parsed
	}
	if opts.MaxChars > 0 && len(b) > opts.MaxChars {
		notice := map[string]any{
			"truncated":      true,
			"original_chars": len(b),
			"max_chars":      opts.MaxChars,
			"preview":        truncateUTF8(string(b), maxInt(256, opts.MaxChars-320)),
			"hint":           "Pass fields=[...], max_items, query.limit, or compact=true to narrow output.",
		}
		nb, _ := json.Marshal(notice)
		return string(nb), notice
	}
	return string(b), shaped
}

// shapeValue compacts/bounds an already constructed Go value and returns compact JSON + structured value.
func shapeValue(v any, opts compactOptions) (string, any) {
	shaped := applyShape(v, opts)
	b, err := json.Marshal(shaped)
	if err != nil {
		return fmt.Sprintf("%v", v), nil
	}
	if opts.MaxChars > 0 && len(b) > opts.MaxChars {
		notice := map[string]any{
			"truncated":      true,
			"original_chars": len(b),
			"max_chars":      opts.MaxChars,
			"preview":        truncateUTF8(string(b), maxInt(256, opts.MaxChars-320)),
			"hint":           "Pass fields=[...], max_items, query.limit, or compact=true to narrow output.",
		}
		nb, _ := json.Marshal(notice)
		return string(nb), notice
	}
	return string(b), shaped
}

func applyShape(v any, opts compactOptions) any {
	if m, ok := v.(map[string]any); ok {
		// Unwrap InkLore {"code":"ok","data":...} envelope cleanly when shaping data.
		if data, hasData := m["data"]; hasData && len(m) <= 3 {
			shapedData := applyCollectionOrObjectShape(data, opts)
			out := map[string]any{"data": shapedData}
			if code, ok := m["code"]; ok {
				out["code"] = code
			}
			if msg, ok := m["message"]; ok && msg != "" {
				out["message"] = msg
			}
			return out
		}
		return applyCollectionOrObjectShape(m, opts)
	}
	return applyCollectionOrObjectShape(v, opts)
}

func applyCollectionOrObjectShape(v any, opts compactOptions) any {
	switch typed := v.(type) {
	case []any:
		return shapeSlice(typed, opts, 0)
	case map[string]any:
		if items, ok := typed["items"].([]any); ok {
			out := make(map[string]any, len(typed)+1)
			for k, val := range typed {
				if k == "items" {
					continue
				}
				if val != nil || !opts.Compact {
					out[k] = val
				}
			}
			capped, dropped := capSlice(items, opts.MaxItems)
			out["items"] = shapeSlice(capped, opts, 0)
			if dropped > 0 {
				out["truncated_items"] = dropped
			}
			return out
		}
		if len(opts.Fields) > 0 {
			return projectFields(typed, opts.Fields, opts)
		}
		if opts.Compact {
			return compactValue(typed, 0, opts.MaxValueChars)
		}
		return typed
	default:
		return v
	}
}

func shapeSlice(items []any, opts compactOptions, depth int) []any {
	capped, _ := capSlice(items, opts.MaxItems)
	out := make([]any, 0, len(capped))
	for _, item := range capped {
		if m, ok := item.(map[string]any); ok {
			if len(opts.Fields) > 0 {
				out = append(out, projectFields(m, opts.Fields, opts))
			} else if opts.Compact {
				out = append(out, compactValue(m, depth+1, opts.MaxValueChars))
			} else {
				out = append(out, m)
			}
		} else {
			out = append(out, item)
		}
	}
	return out
}

func capSlice(items []any, maxItems int) ([]any, int) {
	if maxItems <= 0 || len(items) <= maxItems {
		return items, 0
	}
	return items[:maxItems], len(items) - maxItems
}

func projectFields(m map[string]any, fields []string, opts compactOptions) map[string]any {
	out := make(map[string]any, len(fields))
	for _, f := range fields {
		if val, exists := m[f]; exists {
			if opts.Compact {
				out[f] = compactValue(val, 1, opts.MaxValueChars)
			} else {
				out[f] = val
			}
		}
	}
	return out
}

var heavyNestedKeys = map[string]bool{
	"config":          true,
	"metadata":        true,
	"input_snapshot":  true,
	"output_snapshot": true,
	"expression_ast":  true,
	"schema":          true,
	"headers":         true,
	"payload":         true,
}

func compactValue(v any, depth int, maxStr int) any {
	switch val := v.(type) {
	case nil:
		return nil
	case string:
		if maxStr > 0 && len(val) > maxStr {
			return truncateUTF8(val, maxStr) + fmt.Sprintf("...(+%d chars)", len(val)-maxStr)
		}
		return val
	case []any:
		if len(val) == 0 {
			return nil
		}
		if depth >= 2 && len(val) > 5 {
			return fmt.Sprintf("[%d items]", len(val))
		}
		out := make([]any, 0, len(val))
		for _, item := range val {
			c := compactValue(item, depth+1, maxStr)
			if c != nil {
				out = append(out, c)
			}
		}
		if len(out) == 0 {
			return nil
		}
		return out
	case map[string]any:
		if len(val) == 0 {
			return nil
		}
		if depth >= 2 && len(val) > 6 {
			keys := make([]string, 0, len(val))
			for k := range val {
				keys = append(keys, k)
			}
			slices.Sort(keys)
			if len(keys) > 6 {
				keys = append(keys[:6], "...")
			}
			return fmt.Sprintf("{%d keys: %s}", len(val), strings.Join(keys, ","))
		}
		out := make(map[string]any, len(val))
		for k, child := range val {
			if child == nil || child == "" {
				continue
			}
			if depth >= 1 && heavyNestedKeys[k] {
				if cm, ok := child.(map[string]any); ok && len(cm) > 4 {
					out[k] = fmt.Sprintf("{%d keys}", len(cm))
					continue
				}
			}
			c := compactValue(child, depth+1, maxStr)
			if c != nil && c != "" {
				out[k] = c
			}
		}
		if len(out) == 0 {
			return nil
		}
		return out
	default:
		return val
	}
}

func boundText(raw string, maxChars int) string {
	if maxChars <= 0 || len(raw) <= maxChars {
		return raw
	}
	notice := map[string]any{
		"truncated":      true,
		"original_chars": len(raw),
		"max_chars":      maxChars,
		"preview":        truncateUTF8(raw, maxInt(128, maxChars-256)),
	}
	b, _ := json.Marshal(notice)
	return string(b)
}

func truncateUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	cut := maxBytes
	for cut > 0 && (s[cut]&0xC0) == 0x80 {
		cut--
	}
	return s[:cut]
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
