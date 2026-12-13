package opsmcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

var resourcePaths = map[string]string{
	"agents_approvals":           "/v1/agents/approvals",
	"agents_builtin_tools":       "/v1/agents/builtin-tools",
	"agents_definitions":         "/v1/agents/definitions",
	"agents_mcp_servers":         "/v1/agents/mcp-servers",
	"agents_runs":                "/v1/agents/audit/runs",
	"agents_search_providers":    "/v1/agents/search-providers",
	"agents_tools":               "/v1/agents/tools",
	"agents_workflows":           "/v1/agents/workflows",
	"llm_billing_groups":         "/v1/llm/billing-groups",
	"llm_budget":                 "/v1/llm/budget",
	"llm_channels":               "/v1/llm/channels",
	"llm_keys":                   "/v1/llm/keys",
	"llm_models":                 "/v1/llm/models",
	"llm_policies":               "/v1/llm/task-policies",
	"llm_pricing":                "/v1/llm/pricing",
	"llm_protocols":              "/v1/llm/protocols",
	"llm_providers":              "/v1/llm/providers",
	"llm_task_policies":          "/v1/llm/task-policies",
	"llm_usage":                  "/v1/llm/usage",
	"llm_wallets":                "/v1/llm/wallets",
	"log_settings":               "/v1/platform/logs/settings",
	"mail_settings":              "/v1/platform/mail-settings",
	"mcp_keys":                   "/v1/platform/mcp-keys",
	"mcp_settings":               "/v1/platform/mcp-settings",
	"members":                    "/v1/platform/members",
	"platform_files":             "/v1/platform/files",
	"platform_logs":              "/v1/platform/logs",
	"platform_metrics":           "/v1/platform/metrics",
	"platform_secret_references": "/v1/platform/secret-references",
	"tenants":                    "/v1/platform/tenants",
}

var adminActionOperations = []string{
	"agent_run_force_cancel",
	"agent_run_inspect",
	"agent_stalled_inspect",
	"approval_approve",
	"approval_reject",
	"channel_test",
	"llm_channel_diagnose",
	"llm_route_simulate",
	"llm_routing_diagnose",
	"logs_export",
	"logs_purge",
	"mail_test",
	"mcp_server_discover",
	"mcp_server_sync_tools",
	"member_reset_password",
	"member_revoke_sessions",
	"models_batch",
	"ops_config_snapshot",
	"platform_metrics",
	"pricing_preview",
	"raw_request",
	"run_cancel",
	"search_provider_test",
	"service_diagnose",
	"trace_diagnose",
	"upstream_models",
	"wallet_adjust",
	"wallet_overview",
	"wallet_transactions",
}

func sortedResourceNames() []string {
	resources := make([]string, 0, len(resourcePaths))
	for k := range resourcePaths {
		resources = append(resources, k)
	}
	slices.Sort(resources)
	return resources
}

func toolDefinitions() []map[string]any {
	return toolDefinitionsForConfig(LatestProtocolVersion, false)
}

func toolDefinitionsForProto(proto string) []map[string]any {
	return toolDefinitionsForConfig(proto, false)
}

func toolDefinitionsForConfig(proto string, routingHeaders bool) []map[string]any {
	resources := sortedResourceNames()
	includeOutputSchema := supportsStructuredContent(proto)

	opsHealth := map[string]any{
		"name":        "ops_health",
		"title":       "InkLore API Health & Status",
		"description": "Check /healthz, /readyz, /v1/platform/status, and /v1/platform/secret-references (compact by default).",
		"annotations": map[string]any{
			"readOnlyHint":    true,
			"destructiveHint": false,
			"idempotentHint":  true,
			"openWorldHint":   false,
		},
		"inputSchema": map[string]any{
			"type": "object",
			"properties": map[string]any{
				"compact":   map[string]any{"type": "boolean", "description": "Compact summary mode (default true) to save context."},
				"max_chars": map[string]any{"type": "integer", "description": "Max output characters (default 16000, max 64000)."},
			},
			"additionalProperties": false,
		},
	}
	if includeOutputSchema {
		opsHealth["outputSchema"] = map[string]any{
			"type":     "object",
			"required": []string{"base_url"},
			"properties": map[string]any{
				"base_url":                       map[string]any{"type": "string"},
				"/healthz":                       map[string]any{"type": "object"},
				"/readyz":                        map[string]any{"type": "object"},
				"/v1/platform/status":            map[string]any{"type": "object"},
				"/v1/platform/secret-references": map[string]any{"type": "object"},
			},
			"additionalProperties": true,
		}
	}

	opsLogs := map[string]any{
		"name":        "ops_logs",
		"title":       "InkLore Unified Runtime & Audit Logs",
		"description": "Read local structured slog files and unified database logs (/v1/platform/logs combining runtime telemetry and audit events) with filtering, trace correlation, error summarization, and compact output.",
		"annotations": map[string]any{
			"readOnlyHint":    true,
			"destructiveHint": false,
			"idempotentHint":  true,
			"openWorldHint":   false,
		},
		"inputSchema": map[string]any{
			"type": "object",
			"properties": map[string]any{
				"kind":       map[string]any{"type": "string", "enum": []string{"local", "db", "project", "audit", "all"}},
				"source":     map[string]any{"type": "string", "enum": []string{"all", "project", "audit"}, "description": "Filter unified DB stream by source (defaults to all, project, or audit depending on kind)."},
				"file":       map[string]any{"type": "string"},
				"lines":      map[string]any{"type": "integer", "description": "Max lines/items (default 30, max 1000)."},
				"grep":       map[string]any{"type": "string"},
				"level":      map[string]any{"type": "string", "enum": []string{"DEBUG", "INFO", "WARN", "ERROR"}},
				"domain":     map[string]any{"type": "string"},
				"operation":  map[string]any{"type": "string"},
				"action":     map[string]any{"type": "string"},
				"outcome":    map[string]any{"type": "string", "enum": []string{"succeeded", "denied", "failed"}},
				"trace_id":   map[string]any{"type": "string"},
				"request_id": map[string]any{"type": "string"},
				"status_min": map[string]any{"type": "integer", "description": "Minimum HTTP status filter (e.g. 500 or 400)."},
				"search":     map[string]any{"type": "string"},
				"from":       map[string]any{"type": "string"},
				"to":         map[string]any{"type": "string"},
				"cursor":     map[string]any{"type": "string"},
				"path":       map[string]any{"type": "string", "description": "Deprecated alias mapped to search."},
				"summarize":  map[string]any{"type": "boolean", "description": "Aggregate error counts by domain/operation/error_code to save context."},
				"compact":    map[string]any{"type": "boolean", "description": "Compact output (default true) to save context."},
				"fields":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
				"max_chars":  map[string]any{"type": "integer"},
			},
		},
	}
	if includeOutputSchema {
		opsLogs["outputSchema"] = map[string]any{
			"type":                 "object",
			"additionalProperties": true,
		}
	}

	actionOpProp := map[string]any{"type": "string", "enum": adminActionOperations}
	crudResourceProp := map[string]any{"type": "string", "enum": resources}
	crudActionProp := map[string]any{"type": "string", "enum": []string{"list", "get", "create", "update", "delete", "batch_create", "batch_update", "batch_delete"}}
	if routingHeaders {
		actionOpProp["x-mcp-header"] = "Operation"
		crudResourceProp["x-mcp-header"] = "Resource"
		crudActionProp["x-mcp-header"] = "Action"
	}

	// Deterministic alphabetical order by tool name (MCP 2026-07-28 cache optimization).
	return []map[string]any{
		{
			"name":        "admin_action",
			"title":       "InkLore Admin Operational Actions",
			"description": "Execute Admin ops & composite service diagnostics (service_diagnose, trace_diagnose, agent_stalled_inspect, ops_config_snapshot, platform_metrics, llm_channel_diagnose, llm_routing_diagnose, llm_route_simulate, agent_run_inspect, mcp_server_discover, mcp_server_sync_tools, search_provider_test, wallet_overview, upstream_models, channel_test, pricing_preview, wallet_adjust, wallet_transactions, models_batch, member_reset_password, member_revoke_sessions, mail_test, logs_export, logs_purge, approval_approve, approval_reject, run_cancel, raw_request).",
			"annotations": map[string]any{
				"readOnlyHint":    false,
				"destructiveHint": true,
				"idempotentHint":  false,
				"openWorldHint":   false,
			},
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"operation"},
				"properties": map[string]any{
					"operation":  actionOpProp,
					"id":         map[string]any{"type": "string"},
					"trace_id":   map[string]any{"type": "string", "description": "32-hex trace identifier for trace_diagnose."},
					"request_id": map[string]any{"type": "string", "description": "UUID request identifier for trace_diagnose."},
					"section":    map[string]any{"type": "string", "enum": []string{"all", "platform", "llm", "agents"}, "description": "Section filter for ops_config_snapshot."},
					"method":     map[string]any{"type": "string"},
					"path":       map[string]any{"type": "string"},
					"query":      map[string]any{"type": "object", "description": "For agent_run_inspect use limit (1..100) and cursor from detail.body.data.next_cursor. Detail includes redacted execution hashes, approval decisions and artifact quality."},
					"body":       map[string]any{"type": "object"},
					"idempotent": map[string]any{"type": "boolean"},
					"compact":    map[string]any{"type": "boolean", "description": "Compact summary mode to save context."},
					"fields":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"max_items":  map[string]any{"type": "integer"},
					"max_chars":  map[string]any{"type": "integer"},
				},
			},
		},
		{
			"name":        "admin_crud",
			"title":       "InkLore Admin Resource CRUD",
			"description": "Unified single & batch CRUD for InkLore Admin resources. Supports fields projection, compact mode (default true on list/batch), max_items, and max_chars to save context.",
			"annotations": map[string]any{
				"readOnlyHint":    false,
				"destructiveHint": true,
				"idempotentHint":  false,
				"openWorldHint":   false,
			},
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"resource", "action"},
				"properties": map[string]any{
					"resource":          crudResourceProp,
					"action":            crudActionProp,
					"id":                map[string]any{"type": "string"},
					"expected_revision": map[string]any{"type": "string"},
					"query":             map[string]any{"type": "object"},
					"body":              map[string]any{"type": "object"},
					"items":             map[string]any{"type": "array", "items": map[string]any{"type": "object"}},
					"compact":           map[string]any{"type": "boolean", "description": "Compact list/batch output (default true for list/batch, false for get)."},
					"fields":            map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Optional field projection for returned objects."},
					"max_items":         map[string]any{"type": "integer", "description": "Optional max items returned from list."},
					"max_chars":         map[string]any{"type": "integer", "description": "Max output chars (default 16000, max 64000)."},
				},
			},
		},
		opsHealth,
		{
			"name":        "ops_login",
			"title":       "InkLore Admin Authentication",
			"description": "Authenticate Admin Console session via bearer_token, cookie, /v1/auth/login, or switch tenant.",
			"annotations": map[string]any{
				"readOnlyHint":    false,
				"destructiveHint": false,
				"idempotentHint":  true,
				"openWorldHint":   false,
			},
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"bearer_token":     map[string]any{"type": "string"},
					"cookie":           map[string]any{"type": "string"},
					"email":            map[string]any{"type": "string"},
					"password":         map[string]any{"type": "string"},
					"captcha_id":       map[string]any{"type": "string"},
					"captcha_code":     map[string]any{"type": "string"},
					"switch_tenant_id": map[string]any{"type": "string"},
				},
			},
		},
		opsLogs,
	}
}

func findToolDefinition(name string) (map[string]any, bool) {
	return findToolDefinitionWithConfig(name, false)
}

func findToolDefinitionWithConfig(name string, routingHeaders bool) (map[string]any, bool) {
	for _, def := range toolDefinitionsForConfig(LatestProtocolVersion, routingHeaders) {
		if n, _ := def["name"].(string); n == name {
			return def, true
		}
	}
	return nil, false
}

func isMutatingToolCall(name string, args map[string]any) bool {
	switch name {
	case "ops_health", "ops_logs":
		return false
	case "ops_login":
		return true
	case "admin_crud":
		action := strArg(args, "action", "list")
		return action != "list" && action != "get"
	case "admin_action":
		op := strArg(args, "operation", "")
		switch op {
		case "agent_run_inspect",
			"agent_stalled_inspect",
			"channel_test",
			"llm_channel_diagnose",
			"llm_route_simulate",
			"llm_routing_diagnose",
			"logs_export",
			"mcp_server_discover",
			"ops_config_snapshot",
			"platform_metrics",
			"pricing_preview",
			"service_diagnose",
			"trace_diagnose",
			"upstream_models",
			"wallet_overview",
			"wallet_transactions":
			return false
		case "raw_request":
			method := strings.ToUpper(strArg(args, "method", http.MethodGet))
			return method != http.MethodGet && method != http.MethodHead
		default:
			return true
		}
	default:
		return false
	}
}

func (s *Server) callTool(ctx context.Context, name string, args map[string]any) (text string, structured any, isErr bool, unknownTool bool) {
	switch name {
	case "ops_health", "ops_logs", "ops_login", "admin_crud", "admin_action":
	default:
		return "Unknown tool: " + name, nil, true, true
	}
	if s.isReadOnly(ctx) && isMutatingToolCall(name, args) {
		errPayload := map[string]any{
			"error":     "read_only",
			"tool":      name,
			"resource":  strArg(args, "resource", ""),
			"action":    strArg(args, "action", ""),
			"operation": strArg(args, "operation", ""),
			"message":   "read-only mode forbids mutating tool operation",
		}
		b, _ := json.Marshal(errPayload)
		return string(b), errPayload, true, false
	}
	switch name {
	case "ops_health":
		text, structured, isErr = s.toolHealth(ctx, args)
		return text, structured, isErr, false
	case "ops_logs":
		text, structured, isErr = s.toolLogs(ctx, args)
		return text, structured, isErr, false
	case "ops_login":
		text, isErr = s.toolLogin(ctx, args)
		return text, tryStructuredJSON(text), isErr, false
	case "admin_crud":
		text, structured, isErr = s.toolAdminCRUD(ctx, args)
		return text, structured, isErr, false
	case "admin_action":
		text, structured, isErr = s.toolAdminAction(ctx, args)
		return text, structured, isErr, false
	}
	return "Unknown tool: " + name, nil, true, true
}

func (s *Server) toolHealth(ctx context.Context, args map[string]any) (string, any, bool) {
	opts := parseCompactOptions(args, true)
	out := map[string]any{"base_url": s.baseURL}
	for _, ep := range []string{"/healthz", "/readyz", "/v1/platform/status", "/v1/platform/secret-references"} {
		body, isErr := s.doAPI(ctx, http.MethodGet, ep, nil, nil, false)
		out[ep] = map[string]any{"error": isErr, "body": tryJSON(body)}
	}
	text, shaped := shapeValue(out, opts)
	return text, shaped, false
}

func (s *Server) toolLogs(ctx context.Context, args map[string]any) (string, any, bool) {
	opts := parseCompactOptions(args, true)
	kind := strArg(args, "kind", "all")
	lines := intArg(args, "lines", 30)
	if lines < 1 {
		lines = 30
	}
	if lines > 1000 {
		lines = 1000
	}
	grep := strings.ToLower(strings.TrimSpace(strArg(args, "grep", "")))
	lvl := strings.ToUpper(strings.TrimSpace(strArg(args, "level", "")))
	result := map[string]any{}

	if kind == "local" || kind == "all" {
		localLogs := map[string]any{}
		if auth, hasAuth := ctx.Value(authCtxKey{}).(AuthOverride); hasAuth && !auth.IsSuperAdmin {
			localLogs["restricted"] = "local host log files require super_admin"
		} else {
			files, discErr := s.discoverLogFiles(strArg(args, "file", ""))
			if discErr != nil {
				localLogs["error"] = discErr.Error()
			} else {
				for _, candidate := range files {
					tail, err := tailStructuredLogFile(candidate, lines, grep, lvl)
					if err != nil {
						localLogs[candidate] = err.Error()
					} else {
						localLogs[candidate] = tail
					}
				}
			}
		}
		result["local_files"] = localLogs
	}
	if kind == "db" || kind == "project" || kind == "audit" || kind == "all" {
		q := url.Values{"limit": {fmt.Sprintf("%d", minInt(lines, 100))}}
		src := strArg(args, "source", "")
		if src == "" && (kind == "project" || kind == "audit") {
			src = kind
		}
		if src != "" && src != "all" {
			q.Set("source", src)
		}
		if lvl != "" {
			q.Set("level", lvl)
		}
		if dom := strArg(args, "domain", ""); dom != "" {
			q.Set("domain", dom)
		}
		if op := strArg(args, "operation", ""); op != "" {
			q.Set("operation", op)
		}
		if act := strArg(args, "action", ""); act != "" {
			q.Set("action", act)
		}
		if outcome := strArg(args, "outcome", ""); outcome != "" {
			q.Set("outcome", outcome)
		}
		if traceID := strArg(args, "trace_id", ""); traceID != "" {
			q.Set("trace_id", traceID)
		}
		if reqID := strArg(args, "request_id", ""); reqID != "" {
			q.Set("request_id", reqID)
		}
		if stMin := intArg(args, "status_min", 0); stMin >= 100 {
			q.Set("status_min", fmt.Sprintf("%d", stMin))
		}
		if search := strArg(args, "search", ""); search != "" {
			q.Set("search", search)
		} else if p := strArg(args, "path", ""); p != "" {
			// Map deprecated 'path' arg to valid 'search' param; /v1/platform/logs rejects 'path'.
			q.Set("search", p)
		}
		if from := strArg(args, "from", ""); from != "" {
			q.Set("from", from)
		}
		if to := strArg(args, "to", ""); to != "" {
			q.Set("to", to)
		}
		if cur := strArg(args, "cursor", ""); cur != "" {
			q.Set("cursor", cur)
		}
		body, isErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/logs", q, nil, false)
		parsed := tryJSON(body)
		if boolArg(args, "summarize", false) && !isErr {
			result["logs_summary"] = summarizeUnifiedLogBody(parsed)
		} else {
			result["logs"] = map[string]any{"error": isErr, "body": parsed}
		}
	}
	text, shaped := shapeValue(result, opts)
	return text, shaped, false
}

func (s *Server) toolLogin(ctx context.Context, args map[string]any) (string, bool) {
	if tenantID := strArg(args, "switch_tenant_id", ""); tenantID != "" {
		return s.doAPI(ctx, http.MethodPost, "/v1/auth/switch-tenant", nil, map[string]any{"tenant_id": tenantID}, false)
	}
	_, isHTTPAuth := ctx.Value(authCtxKey{}).(AuthOverride)
	if tok := strArg(args, "bearer_token", ""); tok != "" {
		if isHTTPAuth {
			return `{"error":"forbidden","message":"bearer_token mutation is disabled in shared HTTP mode"}`, true
		}
		s.mu.Lock()
		s.bearerToken = tok
		s.mu.Unlock()
		return `{"ok":true,"mode":"bearer_token"}`, false
	}
	if ck := strArg(args, "cookie", ""); ck != "" {
		if isHTTPAuth {
			return `{"error":"forbidden","message":"cookie mutation is disabled in shared HTTP mode"}`, true
		}
		s.mu.Lock()
		s.rawCookie = ck
		s.mu.Unlock()
		return `{"ok":true,"mode":"cookie"}`, false
	}
	payload := map[string]any{
		"email":    strArg(args, "email", ""),
		"password": strArg(args, "password", ""),
		"audience": "admin",
	}
	if capID := strArg(args, "captcha_id", ""); capID != "" {
		payload["captcha_id"] = capID
		code := strArg(args, "captcha_code", "")
		if code == "" {
			code = strArg(args, "captcha_answer", "")
		}
		payload["captcha_code"] = code
	}
	return s.doAPI(ctx, http.MethodPost, "/v1/auth/login", nil, payload, false)
}

func (s *Server) toolAdminCRUD(ctx context.Context, args map[string]any) (string, any, bool) {
	resource := strArg(args, "resource", "")
	base, ok := resourcePaths[resource]
	if !ok {
		return "unsupported resource: " + resource, nil, true
	}
	action := strArg(args, "action", "list")
	id := strArg(args, "id", "")
	if resource == "mcp_keys" && action != "list" && action != "get" {
		return "mcp_keys is read-only via opsmcp (mutations require browser session + CSRF)", nil, true
	}

	switch action {
	case "list":
		raw, isErr := s.doAPI(ctx, http.MethodGet, base, mapQuery(mapArg(args, "query")), nil, false)
		opts := parseCompactOptions(args, true)
		text, shaped := shapeResponse(raw, opts)
		return text, shaped, isErr
	case "get":
		path := base
		if id != "" {
			path += "/" + url.PathEscape(id)
		}
		raw, isErr := s.doAPI(ctx, http.MethodGet, path, mapQuery(mapArg(args, "query")), nil, false)
		opts := parseCompactOptions(args, false)
		if opts.Compact || len(opts.Fields) > 0 || opts.MaxItems > 0 {
			text, shaped := shapeResponse(raw, opts)
			return text, shaped, isErr
		}
		return boundText(raw, opts.MaxChars), tryStructuredJSON(raw), isErr
	case "create":
		raw, isErr := s.doAPI(ctx, http.MethodPost, base, nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "update":
		path := base
		if id != "" {
			path += "/" + url.PathEscape(id)
		}
		raw, isErr := s.doAPI(ctx, http.MethodPut, path, nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "delete":
		if id == "" {
			return "id required for delete", nil, true
		}
		q := mapQuery(mapArg(args, "query"))
		if rev := strArg(args, "expected_revision", ""); rev != "" {
			q.Set("expected_revision", rev)
		}
		raw, isErr := s.doAPI(ctx, http.MethodDelete, base+"/"+url.PathEscape(id), q, nil, true)
		return raw, tryStructuredJSON(raw), isErr
	case "batch_create", "batch_update", "batch_delete":
		items, ok := args["items"].([]any)
		if !ok || len(items) == 0 {
			return "items array required for batch operation", nil, true
		}
		results := make([]map[string]any, 0, len(items))
		anyErr := false
		for i, rawItem := range items {
			item, _ := rawItem.(map[string]any)
			var resp string
			var isErr bool
			switch action {
			case "batch_create":
				resp, isErr = s.doAPI(ctx, http.MethodPost, base, nil, item, true)
			case "batch_update":
				itemID := strArg(item, "id", "")
				resp, isErr = s.doAPI(ctx, http.MethodPut, base+"/"+url.PathEscape(itemID), nil, item["body"], true)
			case "batch_delete":
				itemID := strArg(item, "id", "")
				q := url.Values{}
				if rev := strArg(item, "expected_revision", ""); rev != "" {
					q.Set("expected_revision", rev)
				}
				resp, isErr = s.doAPI(ctx, http.MethodDelete, base+"/"+url.PathEscape(itemID), q, nil, true)
			}
			if isErr {
				anyErr = true
			}
			results = append(results, map[string]any{"index": i, "error": isErr, "response": tryJSON(resp)})
		}
		opts := parseCompactOptions(args, true)
		text, shaped := shapeValue(map[string]any{"count": len(results), "results": results}, opts)
		return text, shaped, anyErr
	default:
		return "unsupported action: " + action, nil, true
	}
}

func (s *Server) toolAdminAction(ctx context.Context, args map[string]any) (string, any, bool) {
	op := strArg(args, "operation", "")
	id := strArg(args, "id", "")
	switch op {
	case "upstream_models":
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/upstream-models", nil, args["body"], false)
		opts := parseCompactOptions(args, true)
		text, shaped := shapeResponse(raw, opts)
		return text, shaped, isErr
	case "channel_test":
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/channels/test", nil, args["body"], false)
		return raw, tryStructuredJSON(raw), isErr
	case "llm_channel_diagnose":
		out := map[string]any{}
		if id != "" {
			chBody, chErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/channels/"+url.PathEscape(id), nil, nil, false)
			out["channel"] = map[string]any{"error": chErr, "body": tryJSON(chBody)}
		} else {
			chBody, chErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/channels", url.Values{"limit": {"20"}}, nil, false)
			out["channels"] = map[string]any{"error": chErr, "body": tryJSON(chBody)}
		}
		if args["body"] != nil {
			probeBody, probeErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/channels/test", nil, args["body"], false)
			out["probe"] = map[string]any{"error": probeErr, "body": tryJSON(probeBody)}
		}
		secBody, secErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/secret-references", url.Values{"limit": {"20"}}, nil, false)
		out["secret_references"] = map[string]any{"error": secErr, "body": tryJSON(secBody)}
		text, shaped := shapeValue(out, parseCompactOptions(args, true))
		return text, shaped, false
	case "llm_route_simulate":
		if args["body"] == nil {
			return "body required for llm_route_simulate", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/routes/simulate", nil, args["body"], false)
		text, shaped := shapeResponse(raw, parseCompactOptions(args, true))
		return text, shaped, isErr
	case "llm_routing_diagnose":
		out := map[string]any{}
		brkBody, brkErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/routes/breakers", mapQuery(mapArg(args, "query")), nil, false)
		out["breakers"] = map[string]any{"error": brkErr, "body": tryJSON(brkBody)}
		polBody, polErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/task-policies", url.Values{"limit": {"20"}}, nil, false)
		out["task_policies"] = map[string]any{"error": polErr, "body": tryJSON(polBody)}
		if args["body"] != nil {
			simBody, simErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/routes/simulate", nil, args["body"], false)
			out["simulation"] = map[string]any{"error": simErr, "body": tryJSON(simBody)}
		}
		text, shaped := shapeValue(out, parseCompactOptions(args, true))
		return text, shaped, false
	case "mcp_server_discover":
		if id == "" {
			return "id (mcp_server_id) required for mcp_server_discover", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/agents/mcp-servers/"+url.PathEscape(id)+"/discover", nil, args["body"], false)
		text, shaped := shapeResponse(raw, parseCompactOptions(args, true))
		return text, shaped, isErr
	case "mcp_server_sync_tools":
		if id == "" {
			return "id (mcp_server_id) required for mcp_server_sync_tools", nil, true
		}
		body := args["body"]
		if body == nil {
			body = map[string]any{}
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/agents/mcp-servers/"+url.PathEscape(id)+"/sync-tools", nil, body, true)
		text, shaped := shapeResponse(raw, parseCompactOptions(args, true))
		return text, shaped, isErr
	case "agent_run_inspect":
		if id == "" {
			return "id (run_id) required for agent_run_inspect", nil, true
		}
		runBody, runErr := s.doAPI(ctx, http.MethodGet, "/v1/agents/audit/runs/"+url.PathEscape(id), nil, nil, false)
		detailBody, detailErr := s.doAPI(ctx, http.MethodGet, "/v1/agents/audit/runs/"+url.PathEscape(id)+"/detail", mapQuery(mapArg(args, "query")), nil, false)
		out := map[string]any{
			"run":    map[string]any{"error": runErr, "body": tryJSON(runBody)},
			"detail": map[string]any{"error": detailErr, "body": tryJSON(detailBody)},
		}
		// A compacted response would replace the inner page with a count or
		// truncate its signed cursor. Keep the redacted detail payload intact.
		text, shaped := shapeValue(out, parseCompactOptions(args, false))
		return text, shaped, runErr || detailErr
	case "agent_run_force_cancel":
		if id == "" {
			return "id (run_id) required for agent_run_force_cancel", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/agents/audit/runs/"+url.PathEscape(id)+"/force-cancel", nil, map[string]any{}, true)
		return raw, tryStructuredJSON(raw), isErr
	case "wallet_overview":
		out := map[string]any{}
		wq := url.Values{"limit": {"20"}}
		walletsBody, wErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/wallets", wq, nil, false)
		out["wallets"] = map[string]any{"error": wErr, "body": tryJSON(walletsBody)}
		if id != "" {
			txQ := mapQuery(mapArg(args, "query"))
			if txQ.Get("limit") == "" {
				txQ.Set("limit", "10")
			}
			txBody, txErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/wallets/"+url.PathEscape(id)+"/transactions", txQ, nil, false)
			out["transactions"] = map[string]any{"error": txErr, "body": tryJSON(txBody)}
		}
		text, shaped := shapeValue(out, parseCompactOptions(args, true))
		return text, shaped, wErr
	case "pricing_preview":
		if args["body"] == nil {
			return "body required for pricing_preview", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/pricing/preview", nil, args["body"], false)
		return raw, tryStructuredJSON(raw), isErr
	case "wallet_adjust":
		if id == "" {
			return "id (user_id) required for wallet_adjust", nil, true
		}
		if args["body"] == nil {
			return "body required for wallet_adjust", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/wallets/"+url.PathEscape(id)+"/adjust", nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "wallet_transactions":
		if id == "" {
			return "id (user_id) required for wallet_transactions", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodGet, "/v1/llm/wallets/"+url.PathEscape(id)+"/transactions", mapQuery(mapArg(args, "query")), nil, false)
		text, shaped := shapeResponse(raw, parseCompactOptions(args, true))
		return text, shaped, isErr
	case "models_batch":
		if args["body"] == nil {
			return "body required for models_batch", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/llm/models/batch", nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "member_reset_password":
		if id == "" {
			return "id (member_id) required for member_reset_password", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/platform/members/"+url.PathEscape(id)+"/reset-password", nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "member_revoke_sessions":
		if id == "" {
			return "id (member_id) required for member_revoke_sessions", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/platform/members/"+url.PathEscape(id)+"/revoke-sessions", nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "mail_test":
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/platform/mail-settings/test", nil, args["body"], false)
		return raw, tryStructuredJSON(raw), isErr
	case "logs_export":
		raw, isErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/logs/export", mapQuery(mapArg(args, "query")), nil, false)
		maxChars := intArg(args, "max_chars", defaultMaxOutputChars)
		if maxChars <= 0 || maxChars > hardMaxOutputChars {
			maxChars = defaultMaxOutputChars
		}
		return boundText(raw, maxChars), tryStructuredJSON(raw), isErr
	case "logs_purge":
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/platform/logs/purge", nil, args["body"], false)
		return raw, tryStructuredJSON(raw), isErr
	case "platform_metrics":
		raw, isErr := s.doAPI(ctx, http.MethodGet, "/v1/platform/metrics", mapQuery(mapArg(args, "query")), nil, false)
		text, shaped := shapeResponse(raw, parseCompactOptions(args, true))
		return text, shaped, isErr
	case "service_diagnose":
		return s.opServiceDiagnose(ctx, args)
	case "trace_diagnose":
		return s.opTraceDiagnose(ctx, args)
	case "agent_stalled_inspect":
		return s.opAgentStalledInspect(ctx, args)
	case "approval_approve":
		if id == "" {
			return "id (approval_id) required for approval_approve", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/agents/approvals/"+url.PathEscape(id)+"/approve", nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "approval_reject":
		if id == "" {
			return "id (approval_id) required for approval_reject", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/agents/approvals/"+url.PathEscape(id)+"/reject", nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "run_cancel":
		if id == "" {
			return "id (run_id) required for run_cancel", nil, true
		}
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/agents/runs/"+url.PathEscape(id)+"/cancel", nil, args["body"], true)
		return raw, tryStructuredJSON(raw), isErr
	case "search_provider_test":
		raw, isErr := s.doAPI(ctx, http.MethodPost, "/v1/agents/search-providers/test", nil, args["body"], false)
		return raw, tryStructuredJSON(raw), isErr
	case "ops_config_snapshot":
		section := strArg(args, "section", "all")
		eps := snapshotEndpointsForSection(section)
		snap := s.collectOpsSnapshot(ctx, eps)
		text, shaped := shapeValue(snap, parseCompactOptions(args, true))
		return text, shaped, false
	case "raw_request":
		method := strings.ToUpper(strArg(args, "method", http.MethodGet))
		path := strArg(args, "path", "")
		if !strings.HasPrefix(path, "/v1/") {
			return "path must start with /v1/", nil, true
		}
		if path == "/v1/mcp" || strings.HasPrefix(path, "/v1/mcp/") || strings.HasPrefix(path, "/v1/mcp?") {
			return "raw_request cannot target MCP transport endpoints", nil, true
		}
		idemp := boolArg(args, "idempotent", method == http.MethodPost || method == http.MethodPut || method == http.MethodDelete)
		raw, isErr := s.doAPI(ctx, method, path, mapQuery(mapArg(args, "query")), args["body"], idemp)
		opts := parseCompactOptions(args, false)
		if opts.Compact || len(opts.Fields) > 0 || opts.MaxItems > 0 {
			text, shaped := shapeResponse(raw, opts)
			return text, shaped, isErr
		}
		return boundText(raw, opts.MaxChars), tryStructuredJSON(raw), isErr
	default:
		return "unsupported operation: " + op, nil, true
	}
}

func snapshotEndpointsForSection(section string) []string {
	switch section {
	case "platform":
		return []string{
			"/v1/platform/status",
			"/v1/platform/metrics",
			"/v1/platform/secret-references",
			"/v1/platform/mail-settings",
			"/v1/platform/logs/settings",
			"/v1/platform/mcp-settings",
			"/v1/platform/tenants",
		}
	case "llm":
		return []string{
			"/v1/llm/protocols",
			"/v1/llm/providers",
			"/v1/llm/models",
			"/v1/llm/channels",
			"/v1/llm/routes/breakers",
			"/v1/llm/task-policies",
			"/v1/llm/budget",
			"/v1/llm/billing-groups",
		}
	case "agents":
		return []string{
			"/v1/agents/definitions",
			"/v1/agents/workflows",
			"/v1/agents/builtin-tools",
			"/v1/agents/search-providers",
			"/v1/agents/mcp-servers",
		}
	default:
		return []string{
			"/v1/platform/status",
			"/v1/platform/secret-references",
			"/v1/platform/mail-settings",
			"/v1/platform/logs/settings",
			"/v1/platform/mcp-settings",
			"/v1/llm/providers",
			"/v1/llm/models",
			"/v1/llm/channels",
			"/v1/llm/task-policies",
			"/v1/llm/budget",
			"/v1/llm/billing-groups",
			"/v1/agents/mcp-servers",
		}
	}
}

func (s *Server) collectOpsSnapshot(ctx context.Context, endpoints []string) map[string]any {
	out := map[string]any{
		"base_url":  s.baseURL,
		"endpoints": map[string]any{},
	}
	eps := out["endpoints"].(map[string]any)
	for _, ep := range endpoints {
		body, isErr := s.doAPI(ctx, http.MethodGet, ep, nil, nil, false)
		eps[ep] = map[string]any{"error": isErr, "body": tryJSON(body)}
	}
	return out
}

func tryStructuredJSON(s string) any {
	var v any
	if json.Unmarshal([]byte(s), &v) == nil {
		return v
	}
	return nil
}
