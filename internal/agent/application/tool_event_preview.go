package application

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxArgsPreviewBytes   = 1536
	maxResultPreviewBytes = 4096
	maxPreviewStringRunes = 140
	maxLongBodyRunes      = 100
	maxURLPreviewRunes    = 260
	maxPreviewSliceItems  = 6
	maxPreviewDepth       = 3
)

var sensitivePreviewKeyTokens = []string{
	"token",
	"secret",
	"password",
	"passwd",
	"api_key",
	"apikey",
	"authorization",
	"cookie",
	"credential",
	"private_key",
}

var longBodyPreviewKeys = map[string]bool{
	"content":         true,
	"body":            true,
	"text":            true,
	"chapter_content": true,
	"html":            true,
	"raw_text":        true,
	"snippet":         true,
	"summary":         true,
	"description":     true,
	"task_prompt":     true,
}

func isSensitivePreviewKey(key string) bool {
	lower := strings.ToLower(strings.TrimSpace(key))
	if lower == "" {
		return false
	}
	for _, tok := range sensitivePreviewKeyTokens {
		if strings.Contains(lower, tok) {
			return true
		}
	}
	return false
}

func truncateInlineEllipsis(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if maxRunes <= 0 || s == "" {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	if maxRunes <= 1 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-1]) + "…"
}

func truncatePreviewRunes(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if maxRunes <= 0 || s == "" {
		return ""
	}
	total := utf8.RuneCountInString(s)
	if total <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes]) + fmt.Sprintf("…（共 %d 字）", total)
}

func sanitizePreviewValue(key string, val any, depth int) any {
	if isSensitivePreviewKey(key) {
		return "[REDACTED]"
	}
	if depth >= maxPreviewDepth {
		switch v := val.(type) {
		case string:
			return truncatePreviewRunes(v, 80)
		case map[string]any:
			return fmt.Sprintf("{...%d 字段}", len(v))
		case []any:
			return fmt.Sprintf("[...%d 项]", len(v))
		default:
			return v
		}
	}

	switch v := val.(type) {
	case string:
		lowerKey := strings.ToLower(strings.TrimSpace(key))
		if lowerKey == "url" || lowerKey == "source_url" {
			return truncateInlineEllipsis(v, maxURLPreviewRunes)
		}
		if lowerKey == "excerpt" {
			return truncateInlineEllipsis(v, maxURLPreviewRunes)
		}
		limit := maxPreviewStringRunes
		if longBodyPreviewKeys[lowerKey] {
			limit = maxLongBodyRunes
		}
		return truncatePreviewRunes(v, limit)
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, sub := range v {
			out[k] = sanitizePreviewValue(k, sub, depth+1)
		}
		return out
	case []any:
		if len(v) == 0 {
			return v
		}
		limit := len(v)
		truncated := false
		if limit > maxPreviewSliceItems {
			limit = maxPreviewSliceItems
			truncated = true
		}
		out := make([]any, 0, limit+1)
		for i := 0; i < limit; i++ {
			out = append(out, sanitizePreviewValue(key, v[i], depth+1))
		}
		if truncated {
			out = append(out, fmt.Sprintf("…另有 %d 项", len(v)-limit))
		}
		return out
	default:
		return val
	}
}

func sanitizePreviewMap(raw map[string]any, maxBytes int) map[string]any {
	if len(raw) == 0 {
		return nil
	}
	clean := make(map[string]any, len(raw))
	for k, v := range raw {
		if v == nil {
			continue
		}
		if str, ok := v.(string); ok && strings.TrimSpace(str) == "" {
			continue
		}
		clean[k] = sanitizePreviewValue(k, v, 0)
	}
	if len(clean) == 0 {
		return nil
	}
	enforceMapSizeBudget(clean, maxBytes)
	return clean
}

func enforceMapSizeBudget(m map[string]any, maxBytes int) {
	if maxBytes <= 0 || len(m) == 0 {
		return
	}
	for {
		b, err := json.Marshal(m)
		if err != nil || len(b) <= maxBytes {
			return
		}
		var longestKey string
		longestLen := 0
		for k, v := range m {
			vb, mErr := json.Marshal(v)
			if mErr == nil && len(vb) > longestLen {
				longestLen = len(vb)
				longestKey = k
			}
		}
		if longestKey == "" || len(m) <= 1 {
			if longestKey != "" {
				m[longestKey] = truncatePreviewRunes(fmt.Sprintf("%v", m[longestKey]), 48)
			}
			return
		}
		delete(m, longestKey)
	}
}

func previewString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			if s, ok := v.(string); ok {
				if trimmed := strings.TrimSpace(s); trimmed != "" {
					return trimmed
				}
			}
		}
	}
	return ""
}

func previewMap(m map[string]any, key string) map[string]any {
	if m == nil {
		return nil
	}
	if sub, ok := m[key].(map[string]any); ok {
		return sub
	}
	return nil
}

func previewSliceLen(m map[string]any, keys ...string) (int, bool) {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			if arr, ok := v.([]any); ok {
				return len(arr), true
			}
		}
	}
	return 0, false
}

func buildToolArgsPreview(toolKey string, rawArgs json.RawMessage) (string, map[string]any) {
	trimmed := strings.TrimSpace(string(rawArgs))
	if trimmed == "" || trimmed == "null" || trimmed == "{}" {
		return defaultEmptyArgsSummary(toolKey), nil
	}

	var parsed map[string]any
	if err := json.Unmarshal(rawArgs, &parsed); err != nil {
		preview := map[string]any{"raw": truncatePreviewRunes(trimmed, maxLongBodyRunes)}
		return defaultEmptyArgsSummary(toolKey), preview
	}

	preview := sanitizePreviewMap(parsed, maxArgsPreviewBytes)
	action := strings.ToLower(previewString(parsed, "action"))
	title := truncatePreviewRunes(previewString(parsed, "title", "volume_title", "name"), 28)
	query := truncatePreviewRunes(previewString(parsed, "query", "keyword"), 24)

	switch toolKey {
	case "novel_project":
		switch action {
		case "get", "":
			return "读取当前作品信息", preview
		case "create":
			if title != "" {
				return fmt.Sprintf("创建作品《%s》", title), preview
			}
			return "创建新作品", preview
		case "update", "update_meta":
			if title != "" {
				return fmt.Sprintf("更新作品《%s》设定", title), preview
			}
			return "更新作品设定", preview
		case "upsert_volume":
			if title != "" {
				return fmt.Sprintf("保存分卷《%s》", title), preview
			}
			return "保存分卷信息", preview
		case "delete_volume":
			return "删除分卷", preview
		}
	case "novel_chapters":
		switch action {
		case "list", "":
			return "列出章节目录", preview
		case "search":
			if query != "" {
				return fmt.Sprintf("检索章节「%s」", query), preview
			}
			return "检索章节内容", preview
		case "read", "get":
			if title != "" {
				return fmt.Sprintf("读取章节《%s》", title), preview
			}
			return "读取章节详情", preview
		case "create":
			if title != "" {
				return fmt.Sprintf("新建章节《%s》", title), preview
			}
			return "新建章节", preview
		case "write_draft":
			if title != "" {
				return fmt.Sprintf("写入草稿《%s》", title), preview
			}
			return "写入章节草稿", preview
		case "update_meta":
			return "更新章节元信息", preview
		}
	case "novel_chapter_delete":
		return "删除指定章节", preview
	case "novel_outline":
		switch action {
		case "", "read", "get", "list":
			if nodeID := previewString(parsed, "node_id"); nodeID != "" {
				return fmt.Sprintf("读取节点大纲（%s）", truncatePreviewRunes(nodeID, 8)), preview
			}
			return "读取全书大纲与伏笔", preview
		case "upsert_node":
			if title != "" {
				return fmt.Sprintf("保存大纲节点《%s》", title), preview
			}
			return "保存大纲节点", preview
		case "upsert_beat":
			if title != "" {
				return fmt.Sprintf("保存节拍「%s」", title), preview
			}
			return "保存剧情节拍", preview
		case "upsert_scene":
			if title != "" {
				return fmt.Sprintf("保存场景「%s」", title), preview
			}
			return "保存场景设计", preview
		case "upsert_clue", "upsert_foreshadowing":
			clue := truncatePreviewRunes(previewString(parsed, "title", "description", "summary"), 24)
			if clue != "" {
				return fmt.Sprintf("记录伏笔「%s」", clue), preview
			}
			return "记录伏笔线索", preview
		case "resolve_foreshadowing":
			return "回收伏笔线索", preview
		}
	case "novel_worldview":
		switch action {
		case "", "query", "list", "search", "get":
			if query != "" {
				return fmt.Sprintf("检索设定「%s」", query), preview
			}
			return "检索角色与世界观设定", preview
		case "upsert_character", "upsert_entity":
			if title != "" {
				return fmt.Sprintf("写入角色「%s」", title), preview
			}
			return "写入角色设定", preview
		case "upsert_lore":
			if title != "" {
				return fmt.Sprintf("写入设定「%s」", title), preview
			}
			return "写入世界观设定", preview
		case "upsert_relation":
			sub := truncatePreviewRunes(previewString(parsed, "subject_name"), 14)
			obj := truncatePreviewRunes(previewString(parsed, "object_name"), 14)
			pred := truncatePreviewRunes(previewString(parsed, "predicate", "relation_type"), 14)
			if sub != "" && obj != "" && pred != "" {
				return fmt.Sprintf("维护关系「%s → %s → %s」", sub, pred, obj), preview
			}
			if pred != "" {
				return fmt.Sprintf("维护关系「%s」", pred), preview
			}
			return "建立或更新实体关系", preview
		case "batch_upsert_relations":
			if cnt, ok := previewSliceLen(parsed, "relations"); ok && cnt > 0 {
				return fmt.Sprintf("批量维护 %d 条关系链路", cnt), preview
			}
			return "批量维护关系链路", preview
		case "delete_relation":
			sub := truncatePreviewRunes(previewString(parsed, "subject_name"), 14)
			obj := truncatePreviewRunes(previewString(parsed, "object_name"), 14)
			pred := truncatePreviewRunes(previewString(parsed, "predicate", "relation_type"), 14)
			if sub != "" && obj != "" && pred != "" {
				return fmt.Sprintf("删除关系「%s → %s → %s」", sub, pred, obj), preview
			}
			return "删除实体关系链路", preview
		case "check_facts", "validate":
			return "校验设定事实一致性", preview
		}
	case "novel_knowledge":
		switch action {
		case "search":
			if query != "" {
				return fmt.Sprintf("检索知识库「%s」", query), preview
			}
			return "检索知识库资料", preview
		case "list", "":
			if query != "" {
				return fmt.Sprintf("筛选资料「%s」", query), preview
			}
			return "列出知识库文档", preview
		case "read", "get":
			if title != "" {
				return fmt.Sprintf("读取资料《%s》", title), preview
			}
			return "读取知识库文档", preview
		case "save_note", "upsert", "create", "save":
			if title != "" {
				return fmt.Sprintf("保存资料《%s》", title), preview
			}
			return "保存资料笔记", preview
		case "delete":
			return "删除知识库文档", preview
		}
	case "novel_generate_image":
		prompt := truncatePreviewRunes(previewString(parsed, "prompt", "title"), 26)
		if prompt != "" {
			return fmt.Sprintf("生成配图「%s」", prompt), preview
		}
		return "生成作品配图", preview
	case "list_subagents":
		if rf := previewString(parsed, "role_filter"); rf != "" {
			return fmt.Sprintf("查询「%s」子智能体", rf), preview
		}
		return "查询可用专职子智能体", preview
	case "delegate_subagent":
		agentKey := previewString(parsed, "agent_key")
		task := truncatePreviewRunes(previewString(parsed, "task_prompt"), 30)
		if agentKey != "" && task != "" {
			return fmt.Sprintf("委派「%s」：%s", agentKey, task), preview
		}
		if agentKey != "" {
			return fmt.Sprintf("委派「%s」", agentKey), preview
		}
		return "委派子智能体", preview
	case "ask_user":
		if items, ok := parsed["questions"].([]any); ok && len(items) >= 2 {
			return fmt.Sprintf("向作者发起确认提问（共 %d 项）", len(items)), preview
		}
		return "向作者发起确认提问", preview
	case "web_research":
		if action == "fetch" {
			rawURL := previewString(parsed, "url")
			if rawURL != "" {
				if u, uErr := url.Parse(rawURL); uErr == nil && u.Host != "" {
					target := u.Host
					if u.Path != "" && u.Path != "/" {
						target += u.Path
					}
					return fmt.Sprintf("抓取网页「%s」", truncateInlineEllipsis(target, 34)), preview
				}
				return fmt.Sprintf("抓取网页「%s」", truncateInlineEllipsis(rawURL, 34)), preview
			}
			return "抓取网页内容", preview
		}
		target := truncateInlineEllipsis(previewString(parsed, "query", "url"), 32)
		if target != "" {
			return fmt.Sprintf("联网检索「%s」", target), preview
		}
		return "执行联网检索", preview
	}

	if action != "" {
		if title != "" {
			return fmt.Sprintf("操作 %s · %s", action, title), preview
		}
		if query != "" {
			return fmt.Sprintf("操作 %s · %s", action, query), preview
		}
		return fmt.Sprintf("操作：%s", action), preview
	}
	if title != "" {
		return title, preview
	}
	if query != "" {
		return query, preview
	}
	return "", preview
}

func defaultEmptyArgsSummary(toolKey string) string {
	switch toolKey {
	case "list_subagents":
		return "查询可用专职子智能体"
	case "novel_project":
		return "读取当前作品信息"
	case "novel_outline":
		return "读取大纲与伏笔"
	case "novel_worldview":
		return "检索角色与世界观设定"
	case "novel_knowledge":
		return "列出知识库文档"
	default:
		return ""
	}
}

func buildToolResultPreview(toolKey string, resultText string, success bool, errCode string, errMsg string) (string, map[string]any) {
	trimmedErr := strings.TrimSpace(errMsg)
	trimmedCode := strings.TrimSpace(errCode)
	trimmedText := strings.TrimSpace(resultText)

	if !success || trimmedCode != "" || trimmedErr != "" {
		preview := map[string]any{
			"ok": false,
		}
		if trimmedCode != "" {
			preview["error_code"] = trimmedCode
		}
		if trimmedErr != "" {
			preview["error"] = truncatePreviewRunes(trimmedErr, 160)
		} else if trimmedText != "" {
			preview["message"] = truncatePreviewRunes(trimmedText, 160)
		}
		enforceMapSizeBudget(preview, maxResultPreviewBytes)
		if trimmedCode == "agent.tool_arguments_invalid" {
			return "参数校验未通过，等待模型修正重试", preview
		}
		if trimmedErr != "" {
			return "执行失败：" + truncatePreviewRunes(trimmedErr, 40), preview
		}
		if trimmedCode != "" {
			return "执行失败：" + trimmedCode, preview
		}
		return "执行失败", preview
	}

	if trimmedText == "" {
		return "已完成", nil
	}

	var parsed map[string]any
	if err := json.Unmarshal([]byte(trimmedText), &parsed); err != nil {
		var arr []any
		if arrErr := json.Unmarshal([]byte(trimmedText), &arr); arrErr == nil {
			preview := sanitizePreviewMap(map[string]any{
				"count": len(arr),
				"items": arr,
			}, maxResultPreviewBytes)
			return fmt.Sprintf("返回 %d 条记录", len(arr)), preview
		}
		preview := map[string]any{
			"text": truncatePreviewRunes(trimmedText, maxLongBodyRunes),
		}
		return truncatePreviewRunes(trimmedText, 48), preview
	}

	previewInput := parsed
	switch toolKey {
	case "novel_worldview":
		previewInput = compactWorldviewResultForPreview(parsed)
	case "web_research":
		previewInput = compactWebResearchResultForPreview(parsed)
	case "novel_knowledge":
		previewInput = compactKnowledgeResultForPreview(parsed)
	}
	preview := sanitizePreviewMap(previewInput, maxResultPreviewBytes)
	summary := summarizeToolResultJSON(toolKey, parsed)
	return summary, preview
}

func formatWebResearchProviderLabel(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "":
		return ""
	case "tavily":
		return "Tavily"
	case "exa":
		return "Exa"
	case "bocha":
		return "博查"
	case "serper":
		return "Serper"
	case "brave":
		return "Brave"
	case "searxng":
		return "SearXNG"
	case "wikipedia":
		return "Wikipedia"
	case "duckduckgo":
		return "DuckDuckGo"
	case "jina":
		return "Jina"
	case "firecrawl":
		return "Firecrawl"
	case "anysearch":
		return "AnySearch"
	default:
		return strings.TrimSpace(raw)
	}
}

func compactWebResearchResultForPreview(parsed map[string]any) map[string]any {
	out := make(map[string]any, 8)
	action := strings.ToLower(previewString(parsed, "action"))
	if action != "" {
		out["action"] = action
	}
	if prov := previewString(parsed, "provider"); prov != "" {
		out["provider"] = prov
	}
	if q := previewString(parsed, "query"); q != "" {
		out["query"] = truncateInlineEllipsis(q, 140)
	}
	if arr, ok := parsed["results"].([]any); ok {
		out["results_count"] = len(arr)
		limit := len(arr)
		if limit > 5 {
			limit = 5
		}
		compact := make([]any, 0, limit)
		for i := 0; i < limit; i++ {
			item, isMap := arr[i].(map[string]any)
			if !isMap {
				continue
			}
			entry := make(map[string]any, 3)
			if t := previewString(item, "title"); t != "" {
				entry["title"] = truncateInlineEllipsis(t, 46)
			}
			if u := previewString(item, "url"); u != "" {
				entry["url"] = truncateInlineEllipsis(u, 240)
			}
			if s := previewString(item, "snippet"); s != "" {
				entry["snippet"] = truncateInlineEllipsis(s, 88)
			}
			if len(entry) > 0 {
				compact = append(compact, entry)
			}
		}
		out["results"] = compact
	}
	if action == "fetch" {
		if u := previewString(parsed, "url"); u != "" {
			out["url"] = truncateInlineEllipsis(u, 240)
		}
		if t := previewString(parsed, "title"); t != "" {
			out["title"] = truncateInlineEllipsis(t, 60)
		}
		if trunc, ok := parsed["truncated"].(bool); ok {
			out["truncated"] = trunc
		}
		if body := previewString(parsed, "content"); body != "" {
			out["content_length"] = utf8.RuneCountInString(body)
			out["excerpt"] = truncateInlineEllipsis(body, 240)
		}
	}
	return out
}

func compactKnowledgeResultForPreview(parsed map[string]any) map[string]any {
	out := make(map[string]any, len(parsed))
	for k, v := range parsed {
		if k == "content" || k == "docs" || k == "documents" || k == "hits" || k == "chunks" || k == "doc" {
			continue
		}
		out[k] = v
	}
	compactList := func(field string, raw []any) {
		out[field+"_count"] = len(raw)
		limit := len(raw)
		if limit > 5 {
			limit = 5
		}
		compact := make([]any, 0, limit)
		for i := 0; i < limit; i++ {
			item, isMap := raw[i].(map[string]any)
			if !isMap {
				compact = append(compact, raw[i])
				continue
			}
			entry := make(map[string]any, 5)
			if t := previewString(item, "title", "doc_title"); t != "" {
				entry["title"] = truncateInlineEllipsis(t, 46)
			}
			if c := previewString(item, "category"); c != "" {
				entry["category"] = c
			}
			if sc := previewString(item, "scope"); sc != "" {
				entry["scope"] = sc
			}
			if pinned, ok := item["pinned"].(bool); ok && pinned {
				entry["pinned"] = true
			}
			if ex := previewString(item, "snippet", "content", "summary", "text"); ex != "" {
				entry["excerpt"] = truncateInlineEllipsis(ex, 72)
			}
			if len(entry) > 0 {
				compact = append(compact, entry)
			}
		}
		out[field] = compact
	}
	for _, field := range []string{"docs", "documents", "hits", "chunks"} {
		if arr, ok := parsed[field].([]any); ok {
			compactList(field, arr)
		}
	}
	if doc := previewMap(parsed, "doc"); doc != nil {
		dOut := make(map[string]any, 7)
		if t := previewString(doc, "title"); t != "" {
			dOut["title"] = truncateInlineEllipsis(t, 60)
		}
		if c := previewString(doc, "category"); c != "" {
			dOut["category"] = c
		}
		if sc := previewString(doc, "scope"); sc != "" {
			dOut["scope"] = sc
		}
		if pinned, ok := doc["pinned"].(bool); ok {
			dOut["pinned"] = pinned
		}
		if su := previewString(doc, "source_url"); su != "" {
			dOut["source_url"] = truncateInlineEllipsis(su, 240)
		}
		if body := previewString(doc, "content", "summary"); body != "" {
			dOut["content_length"] = utf8.RuneCountInString(body)
			dOut["excerpt"] = truncateInlineEllipsis(body, 200)
		}
		if len(dOut) > 0 {
			out["doc"] = dOut
		}
	}
	return out
}

func compactWorldviewRelationItem(raw map[string]any) map[string]any {
	out := make(map[string]any, 6)
	if id := previewString(raw, "id"); id != "" {
		out["id"] = id
	}
	if s := previewString(raw, "subject_name"); s != "" {
		out["subject_name"] = truncatePreviewRunes(s, 24)
	}
	if p := previewString(raw, "predicate", "relation_type"); p != "" {
		out["predicate"] = truncatePreviewRunes(p, 24)
	}
	if o := previewString(raw, "object_name"); o != "" {
		out["object_name"] = truncatePreviewRunes(o, 24)
	}
	if w, ok := raw["weight"]; ok {
		out["weight"] = w
	}
	if op := previewString(raw, "operation"); op != "" {
		out["operation"] = op
	}
	return out
}

func compactWorldviewResultForPreview(parsed map[string]any) map[string]any {
	cloned := make(map[string]any, len(parsed))
	for k, v := range parsed {
		cloned[k] = v
	}
	if rel := previewMap(parsed, "relation"); rel != nil {
		cloned["relation"] = compactWorldviewRelationItem(rel)
	}
	if arr, ok := parsed["relations"].([]any); ok && len(arr) > 0 {
		limit := len(arr)
		if limit > maxPreviewSliceItems {
			limit = maxPreviewSliceItems
		}
		compactArr := make([]any, 0, limit)
		for i := 0; i < limit; i++ {
			if item, ok := arr[i].(map[string]any); ok {
				compactArr = append(compactArr, compactWorldviewRelationItem(item))
			}
		}
		cloned["relations"] = compactArr
		cloned["relations_count"] = len(arr)
	}
	return cloned
}

func summarizeToolResultJSON(toolKey string, parsed map[string]any) string {
	okVal, hasOK := parsed["ok"].(bool)
	action := strings.ToLower(previewString(parsed, "action"))
	msg := previewString(parsed, "message", "error")

	if hasOK && !okVal {
		if previewString(parsed, "novel_id") == "" && strings.Contains(msg, "未绑定") {
			return "当前会话尚未绑定作品"
		}
		if msg != "" {
			return truncatePreviewRunes(msg, 48)
		}
		return "未完成"
	}

	switch toolKey {
	case "novel_project":
		novelMap := previewMap(parsed, "novel")
		title := previewString(novelMap, "title")
		if title == "" {
			title = previewString(parsed, "title")
		}
		if action == "create" && title != "" {
			return fmt.Sprintf("已创建并绑定《%s》", truncatePreviewRunes(title, 24))
		}
		if volCount, ok := previewSliceLen(parsed, "volumes"); ok && title != "" {
			return fmt.Sprintf("《%s》· 共 %d 卷", truncatePreviewRunes(title, 20), volCount)
		}
		if volMap := previewMap(parsed, "volume"); volMap != nil {
			if vt := previewString(volMap, "title"); vt != "" {
				return fmt.Sprintf("已保存分卷《%s》", truncatePreviewRunes(vt, 22))
			}
		}
		if title != "" {
			return fmt.Sprintf("已读取《%s》", truncatePreviewRunes(title, 24))
		}
	case "novel_chapters":
		if count, ok := previewSliceLen(parsed, "chapters"); ok {
			return fmt.Sprintf("返回 %d 个章节", count)
		}
		if count, ok := previewSliceLen(parsed, "matches", "hits", "results", "items"); ok {
			return fmt.Sprintf("命中 %d 处章节内容", count)
		}
		chMap := previewMap(parsed, "chapter")
		title := previewString(chMap, "title")
		if title == "" {
			title = previewString(parsed, "title")
		}
		wordCount := int(toFloat64(parsed["word_count"]))
		if wordCount <= 0 && chMap != nil {
			wordCount = int(toFloat64(chMap["word_count"]))
		}
		if action == "read" || action == "get" {
			if title != "" && wordCount > 0 {
				return fmt.Sprintf("已读取《%s》· %d 字", truncatePreviewRunes(title, 18), wordCount)
			}
			if title != "" {
				return fmt.Sprintf("已读取《%s》", truncatePreviewRunes(title, 20))
			}
			return "已读取章节内容"
		}
		if rev, hasRev := parsed["revision"]; hasRev {
			if title != "" && wordCount > 0 {
				return fmt.Sprintf("已保存《%s》· %d 字 · rev.%v", truncatePreviewRunes(title, 16), wordCount, rev)
			}
			if title != "" {
				return fmt.Sprintf("已保存《%s》· rev.%v", truncatePreviewRunes(title, 18), rev)
			}
			return fmt.Sprintf("已保存章节草稿（rev.%v）", rev)
		}
		if title != "" {
			return fmt.Sprintf("已处理《%s》", truncatePreviewRunes(title, 24))
		}
	case "list_subagents":
		if arr, ok := parsed["subagents"].([]any); ok {
			return fmt.Sprintf("找到 %d 个可用子智能体", len(arr))
		}
		if countVal, ok := parsed["count"]; ok {
			return fmt.Sprintf("找到 %s 个可用子智能体", strconv.FormatFloat(toFloat64(countVal), 'f', 0, 64))
		}
	case "delegate_subagent":
		if skipped, _ := parsed["skipped_duplicate"].(bool); skipped {
			return "复用已完成的子智能体结果"
		}
		agentTitle := previewString(parsed, "agent_title", "agent_key")
		if agentTitle != "" {
			return fmt.Sprintf("「%s」已完成协作", truncatePreviewRunes(agentTitle, 20))
		}
		return "子智能体协作完成"
	case "novel_worldview":
		if action == "delete_relation" {
			if rel := previewMap(parsed, "relation"); rel != nil {
				sub := truncatePreviewRunes(previewString(rel, "subject_name"), 12)
				obj := truncatePreviewRunes(previewString(rel, "object_name"), 12)
				pred := truncatePreviewRunes(previewString(rel, "predicate", "relation_type"), 12)
				if sub != "" && obj != "" && pred != "" {
					return fmt.Sprintf("已删除关系「%s → %s → %s」", sub, pred, obj)
				}
			}
			return "已删除实体关系"
		}
		if action == "batch_upsert_relations" {
			if cnt, ok := previewSliceLen(parsed, "relations"); ok {
				return fmt.Sprintf("已批量保存 %d 条关系链路", cnt)
			}
			return "已批量保存关系链路"
		}
		if rel := previewMap(parsed, "relation"); rel != nil {
			sub := truncatePreviewRunes(previewString(rel, "subject_name"), 12)
			obj := truncatePreviewRunes(previewString(rel, "object_name"), 12)
			pred := truncatePreviewRunes(previewString(rel, "predicate", "relation_type"), 12)
			if sub != "" && obj != "" && pred != "" {
				return fmt.Sprintf("已保存关系「%s → %s → %s」", sub, pred, obj)
			}
			if pred != "" {
				return fmt.Sprintf("已保存关系「%s」", pred)
			}
		}
		entCount, hasEnt := previewSliceLen(parsed, "entities", "characters")
		relCount, hasRel := previewSliceLen(parsed, "relations")
		if hasEnt || hasRel {
			return fmt.Sprintf("返回 %d 条设定 · %d 条关系", entCount, relCount)
		}
		if ent := previewMap(parsed, "entity"); ent != nil {
			if n := previewString(ent, "name", "title"); n != "" {
				return fmt.Sprintf("已保存设定「%s」", truncatePreviewRunes(n, 20))
			}
		}
		if action == "check_facts" {
			return "完成事实一致性校验"
		}
	case "novel_outline":
		nodeCount, hasNodes := previewSliceLen(parsed, "nodes")
		beatCount, hasBeats := previewSliceLen(parsed, "beats")
		sceneCount, hasScenes := previewSliceLen(parsed, "scenes")
		clueCount, hasClues := previewSliceLen(parsed, "clues", "foreshadowings")
		if hasNodes || hasClues || hasBeats || hasScenes {
			parts := make([]string, 0, 4)
			if hasNodes || hasClues {
				parts = append(parts, fmt.Sprintf("%d 个大纲节点", nodeCount))
			}
			if hasBeats && beatCount > 0 {
				parts = append(parts, fmt.Sprintf("%d 条节拍", beatCount))
			}
			if hasScenes && sceneCount > 0 {
				parts = append(parts, fmt.Sprintf("%d 个场景", sceneCount))
			}
			if hasNodes || hasClues {
				parts = append(parts, fmt.Sprintf("%d 条伏笔", clueCount))
			}
			if len(parts) > 0 {
				return "返回 " + strings.Join(parts, " · ")
			}
		}
		for _, k := range []string{"node", "beat", "scene", "clue"} {
			if sub := previewMap(parsed, k); sub != nil {
				if t := previewString(sub, "title", "description"); t != "" {
					return fmt.Sprintf("已保存「%s」", truncatePreviewRunes(t, 22))
				}
			}
		}
	case "novel_knowledge":
		if count, ok := previewSliceLen(parsed, "hits", "results", "chunks"); ok {
			if count == 0 {
				return "未命中相关知识库资料"
			}
			return fmt.Sprintf("命中 %d 条知识库资料", count)
		}
		if count, ok := previewSliceLen(parsed, "docs", "documents", "items"); ok {
			return fmt.Sprintf("返回 %d 篇资料文档", count)
		}
		if doc := previewMap(parsed, "doc"); doc != nil {
			if t := previewString(doc, "title"); t != "" {
				return fmt.Sprintf("已处理《%s》", truncatePreviewRunes(t, 22))
			}
		}
	case "web_research":
		provLabel := formatWebResearchProviderLabel(previewString(parsed, "provider"))
		if action == "fetch" {
			contentLen := utf8.RuneCountInString(previewString(parsed, "content"))
			title := previewString(parsed, "title")
			if title != "" && contentLen > 0 {
				return fmt.Sprintf("已抓取《%s》· %d 字", truncateInlineEllipsis(title, 18), contentLen)
			}
			if title != "" {
				return fmt.Sprintf("已抓取《%s》", truncateInlineEllipsis(title, 22))
			}
			if contentLen > 0 {
				return fmt.Sprintf("已抓取网页 · %d 字", contentLen)
			}
			return "已完成网页抓取"
		}
		if count, ok := previewSliceLen(parsed, "results"); ok {
			if count == 0 {
				if provLabel != "" {
					return fmt.Sprintf("%s · 未命中结果", provLabel)
				}
				return "未检索到相关网页"
			}
			if provLabel != "" {
				return fmt.Sprintf("%s · 命中 %d 条网页", provLabel, count)
			}
			return fmt.Sprintf("命中 %d 条网页", count)
		}
	}

	if summary := previewString(parsed, "summary", "message"); summary != "" {
		return truncatePreviewRunes(summary, 44)
	}
	return "已完成"
}

func toFloat64(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int:
		return float64(n)
	case int64:
		return float64(n)
	default:
		return 0
	}
}
