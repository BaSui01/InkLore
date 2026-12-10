package opsmcp

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
)

func extractDataMap(raw string) map[string]any {
	v := tryJSON(raw)
	m, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	if data, ok := m["data"].(map[string]any); ok {
		return data
	}
	return m
}

func extractItemsList(raw string) []map[string]any {
	data := extractDataMap(raw)
	if data == nil {
		return nil
	}
	rawItems, ok := data["items"].([]any)
	if !ok {
		return nil
	}
	out := make([]map[string]any, 0, len(rawItems))
	for _, it := range rawItems {
		if m, ok := it.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func summarizeUnifiedLogBody(parsed any) map[string]any {
	m, ok := parsed.(map[string]any)
	if !ok {
		return map[string]any{"raw": parsed}
	}
	data, _ := m["data"].(map[string]any)
	if data == nil {
		data = m
	}
	rawItems, _ := data["items"].([]any)
	type bucket struct {
		Source    string `json:"source"`
		Domain    string `json:"domain"`
		Operation string `json:"operation,omitempty"`
		Action    string `json:"action,omitempty"`
		ErrorCode string `json:"error_code,omitempty"`
		Status    any    `json:"status,omitempty"`
		Count     int    `json:"count"`
		LatestAt  string `json:"latest_at"`
		SampleID  string `json:"sample_trace_or_req"`
	}
	buckets := map[string]*bucket{}
	for _, it := range rawItems {
		row, ok := it.(map[string]any)
		if !ok {
			continue
		}
		src := strArg(row, "source", "project")
		dom := strArg(row, "domain", "")
		op := strArg(row, "operation", "")
		act := strArg(row, "action", "")
		errCode := strArg(row, "error_code", "")
		status := row["status"]
		key := fmt.Sprintf("%s|%s|%s|%s|%s|%v", src, dom, op, act, errCode, status)
		b := buckets[key]
		if b == nil {
			sample := strArg(row, "trace_id", "")
			if sample == "" {
				sample = strArg(row, "request_id", "")
			}
			b = &bucket{
				Source:    src,
				Domain:    dom,
				Operation: op,
				Action:    act,
				ErrorCode: errCode,
				Status:    status,
				LatestAt:  strArg(row, "created_at", ""),
				SampleID:  sample,
			}
			buckets[key] = b
		}
		b.Count++
	}
	list := make([]*bucket, 0, len(buckets))
	for _, b := range buckets {
		list = append(list, b)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Count != list[j].Count {
			return list[i].Count > list[j].Count
		}
		return list[i].LatestAt > list[j].LatestAt
	})
	if len(list) > 20 {
		list = list[:20]
	}
	return map[string]any{
		"total_sampled": len(rawItems),
		"groups":        list,
		"has_more":      data["has_more"],
	}
}

func (s *Server) opServiceDiagnose(ctx context.Context, args map[string]any) (string, any, bool) {
	alerts := []string{}
	overallStatus := "healthy"
	markDegraded := func(msg string) {
		alerts = append(alerts, msg)
		if overallStatus == "healthy" {
			overallStatus = "degraded"
		}
	}
	markUnhealthy := func(msg string) {
		alerts = append(alerts, msg)
		overallStatus = "unhealthy"
	}

	// 1. Health & Readiness
	hzRaw, hzErr := s.doAPI(ctx, http.MethodGet, "/healthz", nil, nil, false)
	rzRaw, rzErr := s.doAPI(ctx, http.MethodGet, "/readyz", nil, nil, false)
	if hzErr {
		markUnhealthy("/healthz failed")
	}
	if rzErr {
		markUnhealthy("/readyz dependency unavailable")
	} else if rzData := extractDataMap(rzRaw); rzData != nil {
		if st := strArg(rzData, "state", ""); st != "" && st != "ready" {
			markDegraded("readiness state: " + st)
		}
	}

	// 2. Platform Status (Queue / Outbox / Deps)
	stRaw, stErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/status", nil, nil, false)
	var statusData map[string]any
	if stErr {
		markDegraded("/v1/platform/status unavailable (auth required or error)")
	} else {
		statusData = extractDataMap(stRaw)
		if statusData != nil {
			if st := strArg(statusData, "state", ""); st == "not_ready" {
				markUnhealthy("platform status is not_ready")
			} else if st == "degraded" {
				markDegraded("platform status is degraded")
			}
			if q, ok := statusData["queue"].(map[string]any); ok {
				if failed, _ := q["failed"].(float64); failed > 0 {
					markDegraded(fmt.Sprintf("platform_jobs failed=%d", int(failed)))
				}
				if waitSec, _ := q["oldest_wait_seconds"].(float64); waitSec >= 60 {
					markDegraded(fmt.Sprintf("platform_jobs oldest_wait_seconds=%d", int(waitSec)))
				}
			}
			if ob, ok := statusData["outbox"].(map[string]any); ok {
				if dl, _ := ob["dead_letter"].(float64); dl > 0 {
					markDegraded(fmt.Sprintf("platform_outbox dead_letter=%d", int(dl)))
				}
			}
		}
	}

	// 3. Process Metrics
	metRaw, metErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/metrics", nil, nil, false)
	var metricsSummary map[string]any
	if !metErr {
		if m := extractDataMap(metRaw); m != nil {
			metricsSummary = map[string]any{
				"uptime_seconds": m["uptime_seconds"],
				"goroutines":     m["goroutines"],
				"heap_alloc_mb":  m["heap_alloc_mb"],
				"gc_cycles":      m["gc_cycles"],
			}
		}
	}

	// 4. Open LLM Breakers
	brkRaw, brkErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/routes/breakers", nil, nil, false)
	openBreakers := []map[string]any{}
	if !brkErr {
		if bData := extractDataMap(brkRaw); bData != nil {
			if list, ok := bData["items"].([]any); ok {
				for _, it := range list {
					if row, ok := it.(map[string]any); ok {
						openKeys, _ := row["OpenKeys"].(float64)
						if openKeys == 0 {
							openKeys, _ = row["open_keys"].(float64)
						}
						openModels, _ := row["open_models"].(float64)
						if openModels == 0 {
							openModels, _ = row["OpenModels"].(float64)
						}
						baseOpen, _ := row["base_url_open"].(bool)
						if !baseOpen {
							baseOpen, _ = row["BaseURLOpen"].(bool)
						}
						if openKeys > 0 || openModels > 0 || baseOpen {
							openBreakers = append(openBreakers, row)
							markDegraded("LLM breaker open on channel " + strArg(row, "Channel", strArg(row, "channel", "unknown")))
						}
					}
				}
			}
		}
	}

	// 5. Recent ERROR logs aggregation
	errRaw, errIsErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/logs", url.Values{"level": {"ERROR"}, "limit": {"50"}}, nil, false)
	var topErrors any
	if !errIsErr {
		summary := summarizeUnifiedLogBody(tryJSON(errRaw))
		topErrors = summary
		if sampled, _ := summary["total_sampled"].(int); sampled > 0 {
			markDegraded(fmt.Sprintf("recent ERROR log entries=%d", sampled))
		}
	}

	// 6. Agent runs health snapshot
	runsRaw, runsErr := s.doAPI(ctx, http.MethodGet, "/v1/agents/audit/runs", url.Values{"limit": {"20"}}, nil, false)
	agentSummary := map[string]any{}
	if !runsErr {
		counts := map[string]int{}
		for _, item := range extractItemsList(runsRaw) {
			st := strArg(item, "status", "unknown")
			counts[st]++
		}
		agentSummary["recent_run_status_counts"] = counts
		if counts["failed"] > 0 {
			markDegraded(fmt.Sprintf("recent failed agent runs=%d", counts["failed"]))
		}
	}

	out := map[string]any{
		"overall_status": overallStatus,
		"alerts":         alerts,
		"healthz":        map[string]any{"error": hzErr, "body": extractDataMap(hzRaw)},
		"readyz":         map[string]any{"error": rzErr, "body": extractDataMap(rzRaw)},
		"platform":       statusData,
		"runtime":        metricsSummary,
		"open_breakers":  openBreakers,
		"top_errors":     topErrors,
		"agent_summary":  agentSummary,
	}
	text, shaped := shapeValue(out, parseCompactOptions(args, true))
	return text, shaped, false
}

func (s *Server) opTraceDiagnose(ctx context.Context, args map[string]any) (string, any, bool) {
	traceID := strings.ToLower(strings.TrimSpace(strArg(args, "trace_id", "")))
	reqID := strings.TrimSpace(strArg(args, "request_id", ""))
	if traceID == "" && reqID == "" {
		rawID := strings.TrimSpace(strArg(args, "id", ""))
		if rawID == "" {
			return "id, trace_id, or request_id required for trace_diagnose", nil, true
		}
		if len(rawID) == 32 && !strings.Contains(rawID, "-") {
			traceID = strings.ToLower(rawID)
		} else {
			reqID = rawID
		}
	}

	q := url.Values{"limit": {"50"}}
	needle := ""
	if traceID != "" {
		q.Set("trace_id", traceID)
		needle = traceID
	}
	if reqID != "" {
		q.Set("request_id", reqID)
		if needle == "" {
			needle = reqID
		}
	}

	dbRaw, dbErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/logs", q, nil, false)
	localMatches := map[string]any{}
	if auth, hasAuth := ctx.Value(authCtxKey{}).(AuthOverride); hasAuth && !auth.IsSuperAdmin {
		localMatches["restricted"] = "local host log files require super_admin"
	} else {
		files, discErr := s.discoverLogFiles(strArg(args, "file", ""))
		if discErr != nil {
			localMatches["error"] = discErr.Error()
		} else {
			for _, candidate := range files {
				tail, err := tailStructuredLogFile(candidate, 50, strings.ToLower(needle), "")
				if err != nil {
					localMatches[candidate] = err.Error()
				} else if len(tail) > 0 {
					localMatches[candidate] = tail
				}
			}
		}
	}

	out := map[string]any{
		"trace_id":      traceID,
		"request_id":    reqID,
		"database_logs": map[string]any{"error": dbErr, "body": tryJSON(dbRaw)},
		"local_matches": localMatches,
	}
	text, shaped := shapeValue(out, parseCompactOptions(args, true))
	return text, shaped, dbErr
}

func (s *Server) opAgentStalledInspect(ctx context.Context, args map[string]any) (string, any, bool) {
	runsRaw, runsErr := s.doAPI(ctx, http.MethodGet, "/v1/agents/audit/runs", url.Values{"limit": {"50"}}, nil, false)
	appRaw, appErr := s.doAPI(ctx, http.MethodGet, "/v1/agents/approvals", url.Values{"limit": {"30"}}, nil, false)
	toolsRaw, toolsErr := s.doAPI(ctx, http.MethodGet, "/v1/agents/tools", url.Values{"limit": {"50"}}, nil, false)

	attentionRuns := []map[string]any{}
	statusCounts := map[string]int{}
	for _, r := range extractItemsList(runsRaw) {
		st := strArg(r, "status", "unknown")
		statusCounts[st]++
		if st == "failed" || st == "running" || st == "waiting_approval" || st == "queued" {
			attentionRuns = append(attentionRuns, map[string]any{
				"id":         r["id"],
				"status":     st,
				"task_kind":  r["task_kind"],
				"error_code": r["error_code"],
				"updated_at": r["updated_at"],
				"started_at": r["started_at"],
			})
		}
	}

	notBoundTools := []map[string]any{}
	for _, tl := range extractItemsList(toolsRaw) {
		if strArg(tl, "execution_status", "") == "not_bound" || !boolArg(tl, "enabled", true) {
			notBoundTools = append(notBoundTools, map[string]any{
				"id":               tl["id"],
				"tool_key":         tl["tool_key"],
				"enabled":          tl["enabled"],
				"execution_status": tl["execution_status"],
				"mcp_server_id":    tl["mcp_server_id"],
			})
		}
	}

	out := map[string]any{
		"runs_error":        runsErr,
		"run_status_counts": statusCounts,
		"attention_runs":    attentionRuns,
		"pending_approvals": map[string]any{"error": appErr, "items": extractItemsList(appRaw)},
		"tools_error":       toolsErr,
		"not_bound_tools":   notBoundTools,
	}
	text, shaped := shapeValue(out, parseCompactOptions(args, true))
	return text, shaped, runsErr && appErr && toolsErr
}
