package opsmcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

func resourceDefinitions() []map[string]any {
	// Deterministic alphabetical order by uri.
	return []map[string]any{
		{
			"uri":         "inklore://ops/config/agents",
			"name":        "ops-config-agents",
			"title":       "Agent Governance & MCP Server Config",
			"description": "Live snapshot of InkLore agent definitions, workflows, builtin tools, and registered external MCP servers.",
			"mimeType":    "application/json",
		},
		{
			"uri":         "inklore://ops/config/llm",
			"name":        "ops-config-llm",
			"title":       "LLM Gateway & Billing Configuration",
			"description": "Live snapshot of DB-backed LLM providers, models, channels, task policies, pricing, budget, and billing groups.",
			"mimeType":    "application/json",
		},
		{
			"uri":         "inklore://ops/config/overview",
			"name":        "ops-config-overview",
			"title":       "InkLore Full Ops Configuration Overview",
			"description": "Aggregated live operational configuration across platform, LLM gateway, and agent governance.",
			"mimeType":    "application/json",
		},
		{
			"uri":         "inklore://ops/config/platform",
			"name":        "ops-config-platform",
			"title":       "Platform & Tenant Configuration",
			"description": "Live snapshot of platform status, secret references, tenants, members, and mail settings.",
			"mimeType":    "application/json",
		},
		{
			"uri":         "inklore://ops/health",
			"name":        "ops-health",
			"title":       "InkLore API Health & Readiness",
			"description": "Live /healthz, /readyz, /v1/platform/status, and /v1/platform/secret-references output.",
			"mimeType":    "application/json",
		},
		{
			"uri":         "inklore://ops/routes",
			"name":        "ops-routes",
			"title":       "InkLore Ops & Admin Route Catalog",
			"description": "Static catalog of supported InkLore Admin/Ops resource names, route paths, and operational actions.",
			"mimeType":    "application/json",
		},
	}
}

func resourceTemplateDefinitions() []map[string]any {
	return []map[string]any{
		{
			"uriTemplate": "inklore://ops/logs/{kind}",
			"name":        "ops-logs-by-kind",
			"title":       "InkLore Logs by Kind",
			"description": "Read recent logs for kind in {local, project, audit, all}.",
			"mimeType":    "application/json",
		},
		{
			"uriTemplate": "inklore://ops/resources/{resource}",
			"name":        "ops-resource-collection",
			"title":       "InkLore Admin Resource Collection",
			"description": "List any InkLore admin_crud resource collection (e.g., llm_providers, llm_channels, llm_task_policies, tenants, members, agents_mcp_servers).",
			"mimeType":    "application/json",
		},
		{
			"uriTemplate": "inklore://ops/resources/{resource}/{id}",
			"name":        "ops-resource-item",
			"title":       "InkLore Admin Resource Item",
			"description": "Read a single InkLore admin_crud resource item by ID.",
			"mimeType":    "application/json",
		},
	}
}

func (s *Server) readResource(ctx context.Context, uri string) (string, string, int, string, bool) {
	uri = strings.TrimSpace(uri)
	switch uri {
	case "inklore://ops/routes":
		payload := map[string]any{
			"base_url":              s.baseURL,
			"protocol_version":      LatestProtocolVersion,
			"supported_versions":    supportedProtocolVersions,
			"admin_crud_resources":  resourcePaths,
			"admin_action_ops":      adminActionOperations,
			"llm_config_invariants": []string{"DB-only LLM config (no .env LLM fallback)", "Allowed protocols: openai, anthropic, gemini, typesafe"},
		}
		b, _ := json.MarshalIndent(payload, "", "  ")
		return string(b), "application/json", 300000, "public", true

	case "inklore://ops/health":
		text, _, _ := s.toolHealth(ctx, map[string]any{"compact": true})
		return text, "application/json", 0, "private", true

	case "inklore://ops/config/overview":
		snap := s.collectOpsSnapshot(ctx, snapshotEndpointsForSection("all"))
		text, _ := shapeValue(snap, compactOptions{Compact: true, MaxValueChars: defaultCompactValueChars, MaxChars: defaultMaxOutputChars})
		return text, "application/json", 5000, "private", true

	case "inklore://ops/config/llm":
		snap := s.collectOpsSnapshot(ctx, snapshotEndpointsForSection("llm"))
		text, _ := shapeValue(snap, compactOptions{Compact: true, MaxValueChars: defaultCompactValueChars, MaxChars: defaultMaxOutputChars})
		return text, "application/json", 5000, "private", true

	case "inklore://ops/config/platform":
		snap := s.collectOpsSnapshot(ctx, []string{
			"/v1/platform/status",
			"/v1/platform/metrics",
			"/v1/platform/secret-references",
			"/v1/platform/tenants",
			"/v1/platform/members",
			"/v1/platform/mail-settings",
		})
		text, _ := shapeValue(snap, compactOptions{Compact: true, MaxValueChars: defaultCompactValueChars, MaxChars: defaultMaxOutputChars})
		return text, "application/json", 5000, "private", true

	case "inklore://ops/config/agents":
		snap := s.collectOpsSnapshot(ctx, snapshotEndpointsForSection("agents"))
		text, _ := shapeValue(snap, compactOptions{Compact: true, MaxValueChars: defaultCompactValueChars, MaxChars: defaultMaxOutputChars})
		return text, "application/json", 5000, "private", true
	}

	if rest, ok := strings.CutPrefix(uri, "inklore://ops/logs/"); ok {
		kind := strings.TrimSpace(rest)
		switch kind {
		case "local", "project", "audit", "all":
			text, _, _ := s.toolLogs(ctx, map[string]any{"kind": kind, "lines": float64(30), "compact": true})
			return text, "application/json", 0, "private", true
		default:
			return "", "", 0, "", false
		}
	}

	if rest, ok := strings.CutPrefix(uri, "inklore://ops/resources/"); ok {
		parts := strings.Split(strings.Trim(rest, "/"), "/")
		if len(parts) == 0 || parts[0] == "" || len(parts) > 2 {
			return "", "", 0, "", false
		}
		base, exists := resourcePaths[parts[0]]
		if !exists {
			return "", "", 0, "", false
		}
		target := base
		if len(parts) == 2 {
			if parts[1] == "" {
				return "", "", 0, "", false
			}
			target += "/" + url.PathEscape(parts[1])
		}
		body, _ := s.doAPI(ctx, http.MethodGet, target, nil, nil, false)
		text, _ := shapeResponse(body, compactOptions{Compact: len(parts) == 1, MaxValueChars: defaultCompactValueChars, MaxChars: defaultMaxOutputChars})
		return text, "application/json", 5000, "private", true
	}

	return "", "", 0, "", false
}

func promptDefinitions() []map[string]any {
	// Deterministic alphabetical order by prompt name.
	return []map[string]any{
		{
			"name":        "ops_audit_tenant_and_billing",
			"title":       "Audit Tenant, Members, and Billing Config",
			"description": "Step-by-step runbook to inspect InkLore tenants, members, billing groups, wallets, and audit logs.",
			"arguments": []map[string]any{
				{
					"name":        "tenant_id",
					"description": "Optional tenant UUID to focus or switch into before auditing.",
					"required":    false,
				},
			},
		},
		{
			"name":        "ops_configure_llm_pipeline",
			"title":       "Configure InkLore DB-Backed LLM Pipeline",
			"description": "Guided checklist to configure an LLM provider, sealed secret key, channel probe, models, task policy, and pricing preview.",
			"arguments": []map[string]any{
				{
					"name":        "protocol",
					"description": "Target LLM protocol (openai, anthropic, gemini, or typesafe).",
					"required":    true,
				},
			},
		},
		{
			"name":        "ops_diagnose_system",
			"title":       "Diagnose InkLore System Health & Logs",
			"description": "Guided operational runbook to check /healthz, /readyz, secret references, project logs, and audit events.",
			"arguments": []map[string]any{
				{
					"name":        "focus",
					"description": "Optional focus area: health, llm, auth, or agents.",
					"required":    false,
				},
			},
		},
	}
}

func buildPrompt(name string, args map[string]any) (string, []map[string]any, error) {
	switch name {
	case "ops_diagnose_system":
		focus := strArg(args, "focus", "health")
		text := fmt.Sprintf(
			"Run an InkLore operational health diagnosis (focus=%s):\n"+
				"1. Call `ops_health` (or read `inklore://ops/health`) to verify `/healthz`, `/readyz`, `/v1/platform/status`, and `/v1/platform/secret-references`.\n"+
				"2. Run `admin_action` (`operation=\"service_diagnose\"`) for a compact cluster summary across dependencies, queue/outbox health, open LLM breakers, top errors, and stalled agents.\n"+
				"3. If unauthenticated (401/403), authenticate via `ops_login` (bearer_token, cookie, or admin credentials).\n"+
				"4. Call `ops_logs` with `kind=\"all\"` or `admin_action` (`operation=\"trace_diagnose\"`) with a failing `trace_id`/`request_id` to inspect local JSON logs, runtime DB logs, and audit events together.\n"+
				"5. If focus is `llm`, read `inklore://ops/config/llm` and probe channels with `admin_action` (`operation=\"llm_routing_diagnose\"` / `operation=\"channel_test\"`).\n"+
				"6. Summarize root causes and non-destructive remediation steps.",
			focus,
		)
		return "InkLore system health diagnosis runbook", []map[string]any{
			{
				"role":    "user",
				"content": map[string]any{"type": "text", "text": text},
			},
		}, nil

	case "ops_configure_llm_pipeline":
		proto := strArg(args, "protocol", "")
		if proto == "" {
			return "", nil, fmt.Errorf("missing required argument: protocol")
		}
		text := fmt.Sprintf(
			"Configure an InkLore DB-backed LLM pipeline for protocol=%q (never configure LLM models/keys via .env):\n"+
				"1. Read `inklore://ops/config/llm` to inspect existing providers, keys, channels, models, and task policies.\n"+
				"2. Ensure a provider exists via `admin_crud` (`resource=\"llm_providers\"`). Only `openai`, `anthropic`, `gemini`, and `typesafe` protocols are allowed.\n"+
				"3. Create or verify the sealed Secret Store key via `admin_crud` (`resource=\"llm_keys\"`, never log plaintext secrets).\n"+
				"4. Create/update the channel via `admin_crud` (`resource=\"llm_channels\"`) and verify upstream connectivity via `admin_action` (`operation=\"upstream_models\"` and `operation=\"channel_test\"`).\n"+
				"5. Register models via `admin_crud` (`resource=\"llm_models\"`) or `admin_action` (`operation=\"models_batch\"`).\n"+
				"6. Preview pricing formulas via `admin_action` (`operation=\"pricing_preview\"`), then publish task policies via `admin_crud` (`resource=\"llm_task_policies\"`, `/v1/llm/task-policies`).",
			proto,
		)
		return "InkLore DB-only LLM configuration pipeline", []map[string]any{
			{
				"role":    "user",
				"content": map[string]any{"type": "text", "text": text},
			},
		}, nil

	case "ops_audit_tenant_and_billing":
		tenantID := strArg(args, "tenant_id", "(current)")
		text := fmt.Sprintf(
			"Audit InkLore tenant, members, and billing configuration (tenant_id=%s):\n"+
				"1. If a specific tenant_id was supplied, switch context using `ops_login` (`switch_tenant_id`).\n"+
				"2. List `tenants` and `members` via `admin_crud`.\n"+
				"3. Inspect `llm_billing_groups`, `llm_budget`, `llm_wallets`, and `llm_usage` via `admin_crud` (and `admin_action` `operation=\"wallet_transactions\"` for specific user_id).\n"+
				"4. Export or review unified logs & audit events (`platform_logs`) via `ops_logs` (`kind=\"audit\"`) or `admin_action` (`operation=\"logs_export\"`).",
			tenantID,
		)
		return "InkLore tenant and billing audit runbook", []map[string]any{
			{
				"role":    "user",
				"content": map[string]any{"type": "text", "text": text},
			},
		}, nil

	default:
		return "", nil, fmt.Errorf("unknown prompt: %s", name)
	}
}

func completeArgument(refType, refName, argName, prefix string) []string {
	var candidates []string
	switch {
	case refType == "ref/prompt" && refName == "ops_configure_llm_pipeline" && argName == "protocol":
		candidates = []string{"openai", "anthropic", "gemini", "typesafe"}
	case refType == "ref/prompt" && refName == "ops_diagnose_system" && argName == "focus":
		candidates = []string{"health", "llm", "auth", "agents"}
	case refType == "ref/resource" && argName == "kind":
		candidates = []string{"local", "db", "project", "audit", "all"}
	case refType == "ref/resource" && argName == "resource":
		candidates = sortedResourceNames()
	}
	if len(candidates) == 0 {
		return []string{}
	}
	p := strings.ToLower(strings.TrimSpace(prefix))
	var out []string
	for _, c := range candidates {
		if p == "" || strings.HasPrefix(strings.ToLower(c), p) {
			out = append(out, c)
		}
	}
	return out
}
