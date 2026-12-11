/**
 * @inklore/admin-console - 内置运维 MCP 工具与可管资源目录面板
 * 将底层 Ops MCP 工具、27 项复合运维动作与 28 项资源集合结构化呈现，支持权限过滤、搜索与一键复制调用模板。
 */

import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  Search,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { Badge, CopyButton, Input, isImeComposing, SegmentedControl, useToast } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { PlatformMcpToolSummary } from "../api/adminApi";

type ToolPermissionFilter = "all" | "readonly" | "mutating";

interface ToolParamSpec {
  name: string;
  type: string;
  required?: boolean;
  desc: string;
}

interface OpsToolMeta {
  zhTitle: string;
  zhSummary: string;
  params: ToolParamSpec[];
  exampleArgs: Record<string, unknown>;
}

interface ActionMeta {
  name: string;
  label: string;
  desc: string;
  category: "diagnose" | "llm" | "platform" | "agent";
  readOnly: boolean;
  exampleArgs: Record<string, unknown>;
}

interface ResourceMeta {
  key: string;
  label: string;
  domain: "llm" | "agent" | "platform";
}

const TOOL_METADATA: Record<string, OpsToolMeta> = {
  ops_health: {
    zhTitle: "系统健康与密钥引用检查",
    zhSummary: "巡检 API 存活与就绪探针（/healthz、/readyz）、平台运行状态与密钥引用概览，默认开启紧凑输出。",
    params: [
      { name: "compact", type: "boolean", desc: "紧凑摘要模式（默认 true，节省上下文）" },
      { name: "max_chars", type: "integer", desc: "最大输出字符数（默认 16000，上限 64000）" },
    ],
    exampleArgs: { compact: true },
  },
  ops_logs: {
    zhTitle: "统一运行日志与审计检索",
    zhSummary: "查询本地结构化 slog 日志与数据库统一日志（运行时日志 + 安全审计事件），支持按 trace_id 关联与错误聚合。",
    params: [
      { name: "kind", type: "enum", desc: "日志来源：local | db | project | audit | all" },
      { name: "source", type: "enum", desc: "DB 流细分：all | project | audit" },
      { name: "lines", type: "integer", desc: "返回条目上限（默认 30，最大 1000）" },
      { name: "level", type: "string", desc: "级别过滤，例如 ERROR / WARN" },
    ],
    exampleArgs: { kind: "all", level: "ERROR", lines: 30 },
  },
  ops_login: {
    zhTitle: "运维会话鉴权与租户切换",
    zhSummary: "在本地 stdio 模式通过账号密码/Bearer/Cookie 登录，并支持跨租户上下文切换（HTTP 模式直接由 API Key / Bearer 鉴权，禁用会话覆盖）。",
    params: [
      { name: "bearer_token", type: "string", desc: "管理员 JWT Bearer Token（仅本地 stdio 模式）" },
      { name: "email / password", type: "string", desc: "管理员账号密码（配合图形验证码）" },
      { name: "captcha_id / captcha_code", type: "string", desc: "图形验证码 ID 与验证码答案" },
      { name: "switch_tenant_id", type: "string", desc: "目标租户 UUID，切换当前操作租户" },
    ],
    exampleArgs: { email: "admin@example.com", password: "<ADMIN_PASSWORD>", captcha_id: "<CAPTCHA_ID>", captcha_code: "<CODE>" },
  },
  admin_crud: {
    zhTitle: "统一资源单条与批量 CRUD",
    zhSummary: "覆盖 28 类管理端核心资源的查询、详情、创建、修订与批量操作，支持字段裁剪（fields）与乐观锁 revision 校验。",
    params: [
      { name: "resource", type: "string", required: true, desc: "目标资源标识，如 llm_channels / tenants" },
      { name: "action", type: "enum", required: true, desc: "list | get | create | update | delete | batch_*" },
      { name: "id", type: "string", desc: "get / update / delete 时必填的资源 ID" },
      { name: "fields", type: "string[]", desc: "仅返回指定字段，降低负载体积" },
      { name: "compact", type: "boolean", desc: "列表/批量默认 true" },
    ],
    exampleArgs: { resource: "llm_channels", action: "list", compact: true, max_items: 20 },
  },
  admin_action: {
    zhTitle: "复合诊断与高阶运维动作",
    zhSummary: "聚合全链路诊断、模型选路/熔断排查、渠道探针测速、钱包调账、审批处置与日志清理等专项运维命令。",
    params: [
      { name: "operation", type: "string", required: true, desc: "具体运维动作标识（见下方动作清单）" },
      { name: "id", type: "string", desc: "渠道、成员、运行或审批单 ID" },
      { name: "trace_id / request_id", type: "string", desc: "全链路诊断所需追踪 ID" },
      { name: "body / query", type: "object", desc: "动作对应的请求体或查询参数" },
    ],
    exampleArgs: { operation: "service_diagnose", compact: true },
  },
};

const ADMIN_ACTIONS: ActionMeta[] = [
  // 诊断与巡检
  { name: "service_diagnose", label: "全局服务诊断", desc: "聚合健康探针、开放熔断器、最近 ERROR 日志与卡滞任务", category: "diagnose", readOnly: true, exampleArgs: { operation: "service_diagnose", compact: true } },
  { name: "trace_diagnose", label: "全链路追踪诊断", desc: "按 trace_id 或 request_id 关联日志、审计与模型消费记录", category: "diagnose", readOnly: true, exampleArgs: { operation: "trace_diagnose", trace_id: "<32-hex-trace-id>" } },
  { name: "ops_config_snapshot", label: "运行配置快照", desc: "导出脱敏后的平台、模型网关与智能体配置概览", category: "diagnose", readOnly: true, exampleArgs: { operation: "ops_config_snapshot", section: "all" } },
  { name: "platform_metrics", label: "平台运行指标", desc: "读取实时网关延迟、Token 吞吐与熔断计数指标", category: "diagnose", readOnly: true, exampleArgs: { operation: "platform_metrics" } },

  // 模型与网关
  { name: "llm_routing_diagnose", label: "选路与熔断巡检", desc: "拉取三级熔断快照、任务策略并可选执行选路模拟", category: "llm", readOnly: true, exampleArgs: { operation: "llm_routing_diagnose" } },
  { name: "llm_route_simulate", label: "路由策略模拟", desc: "模拟指定模型/任务的候选渠道权重与熔断过滤结果", category: "llm", readOnly: true, exampleArgs: { operation: "llm_route_simulate", body: { model_id: "<MODEL_ID>" } } },
  { name: "llm_channel_diagnose", label: "渠道深度诊断", desc: "核查渠道绑定、密钥引用并可触发实时探测", category: "llm", readOnly: true, exampleArgs: { operation: "llm_channel_diagnose", id: "<CHANNEL_ID>" } },
  { name: "channel_test", label: "渠道连通性探针", desc: "向目标渠道发起一次非持久化真实接口探测", category: "llm", readOnly: true, exampleArgs: { operation: "channel_test", body: { channel_id: "<CHANNEL_ID>", test_model: "gpt-4o" } } },
  { name: "upstream_models", label: "拉取上游模型目录", desc: "从厂商或代理网关实时获取可用模型清单", category: "llm", readOnly: true, exampleArgs: { operation: "upstream_models", body: { protocol: "openai", base_url: "https://api.example.com/v1", channel_id: "<CHANNEL_ID>" } } },
  { name: "pricing_preview", label: "计价公式预览", desc: "按模型计价表达式与分组倍率试算消费金额", category: "llm", readOnly: true, exampleArgs: { operation: "pricing_preview", body: { expr_source: "v1:tier(\"default\", p * 2.5 + c * 10)", input_tokens: 1000, output_tokens: 500 } } },
  { name: "models_batch", label: "模型批量变更", desc: "按显式确认列表批量导入或创建在册模型条目", category: "llm", readOnly: false, exampleArgs: { operation: "models_batch", body: { items: [{ provider_id: "<PROVIDER_ID>", upstream_name: "gpt-4o", title: "GPT-4o", model_type: "llm" }] } } },

  // 平台、计费与日志
  { name: "wallet_overview", label: "钱包总览排查", desc: "汇总租户钱包账户余额及近端流水", category: "platform", readOnly: true, exampleArgs: { operation: "wallet_overview" } },
  { name: "wallet_transactions", label: "钱包流水查询", desc: "按用户查询钱包充值、预扣、结算及调整记录", category: "platform", readOnly: true, exampleArgs: { operation: "wallet_transactions", id: "<USER_ID>" } },
  { name: "wallet_adjust", label: "钱包人工调账", desc: "向指定成员钱包增减额度并生成不可篡改流水", category: "platform", readOnly: false, exampleArgs: { operation: "wallet_adjust", id: "<USER_ID>", body: { delta_nano_usd: 1000000000, note: "ops adjust" } } },
  { name: "member_reset_password", label: "成员密码重置", desc: "为指定后台或创作者成员重新设定登录密码", category: "platform", readOnly: false, exampleArgs: { operation: "member_reset_password", id: "<MEMBER_ID>", body: { expected_revision: 1, new_password: "<NEW_PASSWORD>" } } },
  { name: "member_revoke_sessions", label: "吊销成员会话", desc: "立即使指定成员全部活跃 Refresh/Access 会话失效", category: "platform", readOnly: false, exampleArgs: { operation: "member_revoke_sessions", id: "<MEMBER_ID>", body: { expected_revision: 1 } } },
  { name: "mail_test", label: "SMTP 邮件测试", desc: "使用当前邮件配置发送验证测试邮件", category: "platform", readOnly: false, exampleArgs: { operation: "mail_test", body: { expected_revision: 1 } } },
  { name: "logs_export", label: "日志与审计导出", desc: "按过滤条件导出统一日志与安全审计数据", category: "platform", readOnly: true, exampleArgs: { operation: "logs_export", query: { level: "ERROR", limit: 100 } } },
  { name: "logs_purge", label: "历史日志清理", desc: "按保留周期清理过期运行时日志（不影响受保护审计记录）", category: "platform", readOnly: false, exampleArgs: { operation: "logs_purge", body: { mode: "retention", older_than_days: 30 } } },
  { name: "raw_request", label: "受控原始 API 透传", desc: "向管理端受支持端点直接发送自定义 GET/POST/PUT/DELETE 请求", category: "platform", readOnly: false, exampleArgs: { operation: "raw_request", method: "GET", path: "/v1/platform/status" } },

  // 智能体治理
  { name: "agent_run_inspect", label: "运行实例排查", desc: "查看单次智能体运行状态、脱敏节点耗时/RSI、步进与生成产物列表", category: "agent", readOnly: true, exampleArgs: { operation: "agent_run_inspect", id: "<RUN_ID>" } },
  { name: "agent_run_force_cancel", label: "审计强制中止运行", desc: "从管理端审计边界强制终止异常运行、级联中止节点并释放队列", category: "agent", readOnly: false, exampleArgs: { operation: "agent_run_force_cancel", id: "<RUN_ID>" } },
  { name: "agent_stalled_inspect", label: "卡滞运行巡检", desc: "定位长时间未心跳或卡在等待审批中的运行实例", category: "agent", readOnly: true, exampleArgs: { operation: "agent_stalled_inspect" } },
  { name: "approval_approve", label: "审批放行动作", desc: "人工批准挂起的智能体敏感工具执行请求", category: "agent", readOnly: false, exampleArgs: { operation: "approval_approve", id: "<APPROVAL_ID>" } },
  { name: "approval_reject", label: "审批驳回动作", desc: "人工驳回挂起的智能体工具执行请求", category: "agent", readOnly: false, exampleArgs: { operation: "approval_reject", id: "<APPROVAL_ID>" } },
  { name: "run_cancel", label: "强制取消运行", desc: "终止仍在执行中的智能体运行并释放租约", category: "agent", readOnly: false, exampleArgs: { operation: "run_cancel", id: "<RUN_ID>" } },
  { name: "mcp_server_discover", label: "探测 MCP 端点能力", desc: "读取已登记 MCP 服务的远端工具与能力描述", category: "agent", readOnly: true, exampleArgs: { operation: "mcp_server_discover", id: "<MCP_SERVER_ID>" } },
  { name: "mcp_server_sync_tools", label: "同步 MCP 工具版本", desc: "将探测结果写入租户智能体工具目录", category: "agent", readOnly: false, exampleArgs: { operation: "mcp_server_sync_tools", id: "<MCP_SERVER_ID>" } },
];

const RESOURCE_METADATA: Record<string, ResourceMeta> = {
  llm_providers: { key: "llm_providers", label: "厂商配置", domain: "llm" },
  llm_channels: { key: "llm_channels", label: "渠道管理", domain: "llm" },
  llm_keys: { key: "llm_keys", label: "密钥池", domain: "llm" },
  llm_models: { key: "llm_models", label: "模型配置", domain: "llm" },
  llm_protocols: { key: "llm_protocols", label: "协议目录", domain: "llm" },
  llm_task_policies: { key: "llm_task_policies", label: "任务路由策略", domain: "llm" },
  llm_policies: { key: "llm_policies", label: "路由策略（别名）", domain: "llm" },
  llm_pricing: { key: "llm_pricing", label: "计价修订", domain: "llm" },
  llm_budget: { key: "llm_budget", label: "租户预算", domain: "llm" },
  llm_billing_groups: { key: "llm_billing_groups", label: "计费分组", domain: "llm" },
  llm_wallets: { key: "llm_wallets", label: "用户钱包", domain: "llm" },
  llm_usage: { key: "llm_usage", label: "用量账单", domain: "llm" },
  agents_definitions: { key: "agents_definitions", label: "智能体定义", domain: "agent" },
  agents_workflows: { key: "agents_workflows", label: "工作流编排", domain: "agent" },
  agents_runs: { key: "agents_runs", label: "运行审计", domain: "agent" },
  agents_approvals: { key: "agents_approvals", label: "高危审批", domain: "agent" },
  agents_tools: { key: "agents_tools", label: "工具目录", domain: "agent" },
  agents_builtin_tools: { key: "agents_builtin_tools", label: "内置工具", domain: "agent" },
  agents_mcp_servers: { key: "agents_mcp_servers", label: "Agent MCP 目录", domain: "agent" },
  tenants: { key: "tenants", label: "租户管理", domain: "platform" },
  members: { key: "members", label: "成员权限", domain: "platform" },
  platform_logs: { key: "platform_logs", label: "日志与审计", domain: "platform" },
  log_settings: { key: "log_settings", label: "日志设置", domain: "platform" },
  mail_settings: { key: "mail_settings", label: "邮件服务", domain: "platform" },
  mcp_keys: { key: "mcp_keys", label: "MCP API Keys", domain: "platform" },
  mcp_settings: { key: "mcp_settings", label: "MCP 热配置", domain: "platform" },
  platform_metrics: { key: "platform_metrics", label: "运行指标", domain: "platform" },
  platform_files: { key: "platform_files", label: "平台文件", domain: "platform" },
  platform_secret_references: { key: "platform_secret_references", label: "密钥引用", domain: "platform" },
};

const ACTION_CATEGORY_LABELS: Record<ActionMeta["category"], string> = {
  diagnose: "服务诊断",
  llm: "网关与模型",
  platform: "平台与计费",
  agent: "智能体治理",
};

const RESOURCE_DOMAIN_LABELS: Record<ResourceMeta["domain"], string> = {
  llm: "网关与计费域",
  platform: "平台与审计域",
  agent: "智能体与工作流域",
};

function buildMcpToolSnippet(name: string, args: Record<string, unknown>): string {
  return JSON.stringify(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
      },
    },
    null,
    2
  );
}

interface McpOpsToolsPanelProps {
  tools: PlatformMcpToolSummary[];
  resources: string[];
  runtimeReadOnly: boolean;
}

export function McpOpsToolsPanel({ tools, resources, runtimeReadOnly }: McpOpsToolsPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();

  const [permFilter, setPermFilter] = useState<ToolPermissionFilter>("all");
  const [rawSearch, setRawSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({
    admin_action: true,
  });
  const [selectedResource, setSelectedResource] = useState<string>("llm_channels");
  const [actionCategoryFilter, setActionCategoryFilter] = useState<ActionMeta["category"] | "all">("all");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(rawSearch.trim().toLowerCase());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [rawSearch]);

  const toggleExpand = (toolName: string) => {
    setExpandedTools((prev) => ({ ...prev, [toolName]: !prev[toolName] }));
  };

  const filteredTools = useMemo(() => {
    const q = debouncedSearch;
    return tools.filter((tool) => {
      if (permFilter === "readonly" && !tool.read_only_hint) return false;
      if (permFilter === "mutating" && tool.read_only_hint) return false;
      if (!q) return true;
      const meta = TOOL_METADATA[tool.name];
      const hay = [
        tool.name,
        tool.title,
        tool.description,
        meta?.zhTitle ?? "",
        meta?.zhSummary ?? "",
        ...(tool.name === "admin_action"
          ? ADMIN_ACTIONS.map((a) => `${a.name} ${a.label} ${a.desc}`)
          : []),
        ...(tool.name === "admin_crud"
          ? resources.map((r) => `${r} ${RESOURCE_METADATA[r]?.label ?? ""}`)
          : []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [tools, resources, permFilter, debouncedSearch]);

  const filteredActions = useMemo(() => {
    const q = debouncedSearch;
    return ADMIN_ACTIONS.filter((act) => {
      if (actionCategoryFilter !== "all" && act.category !== actionCategoryFilter) return false;
      if (permFilter === "readonly" && !act.readOnly) return false;
      if (permFilter === "mutating" && act.readOnly) return false;
      if (!q) return true;
      return (
        act.name.toLowerCase().includes(q) ||
        act.label.toLowerCase().includes(q) ||
        act.desc.toLowerCase().includes(q)
      );
    });
  }, [actionCategoryFilter, permFilter, debouncedSearch]);

  const groupedResources = useMemo(() => {
    const q = debouncedSearch;
    const buckets: Record<ResourceMeta["domain"], ResourceMeta[]> = {
      llm: [],
      platform: [],
      agent: [],
    };
    for (const key of resources) {
      const meta: ResourceMeta = RESOURCE_METADATA[key] ?? {
        key,
        label: key,
        domain: key.startsWith("llm_")
          ? "llm"
          : key.startsWith("agents_")
            ? "agent"
            : "platform",
      };
      if (q && !meta.key.toLowerCase().includes(q) && !meta.label.toLowerCase().includes(q)) {
        continue;
      }
      buckets[meta.domain].push(meta);
    }
    return buckets;
  }, [resources, debouncedSearch]);

  const visibleResourceCount =
    groupedResources.llm.length + groupedResources.platform.length + groupedResources.agent.length;

  return (
    <div className="inklore-glass-card rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] overflow-hidden">
      {/* Header & Controls */}
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-[var(--action-primary)]/10 text-[var(--action-primary)] flex items-center justify-center">
            <Cpu className="w-4 h-4" />
          </span>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t("admin.mcp_page.tools_section", String(tools.length))}
              </h2>
              {runtimeReadOnly && (
                <Badge size="sm" variant="warning">
                  {t("admin.mcp_page.tools_readonly_enforced")}
                </Badge>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap w-full lg:w-auto">
          <SegmentedControl
            size="sm"
            value={permFilter}
            onChange={(val) => setPermFilter(val as ToolPermissionFilter)}
            ariaLabel={t("admin.mcp_page.filter_perm_aria")}
            options={[
              { value: "all", label: t("admin.mcp_page.filter_all", String(tools.length)) },
              {
                value: "readonly",
                label: t("admin.mcp_page.badge_readonly"),
              },
              {
                value: "mutating",
                label: t("admin.mcp_page.badge_mutating"),
              },
            ]}
          />

          <div className="w-full sm:w-64 relative">
            <Input
              value={rawSearch}
              onChange={(e) => setRawSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || isImeComposing(e)) return;
                if (e.key === "Enter") {
                  setDebouncedSearch(rawSearch.trim().toLowerCase());
                }
              }}
              placeholder={t("admin.mcp_page.search_tools_ph")}
              prefixIcon={<Search className="w-3.5 h-3.5" />}
              className="h-8 text-xs pr-7"
            />
            {rawSearch && (
              <button
                type="button"
                aria-label={t("admin.mcp_page.search_clear")}
                onClick={() => {
                  setRawSearch("");
                  setDebouncedSearch("");
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] p-0.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Tool List */}
      <div className="p-5 space-y-4 text-xs">
        {filteredTools.length === 0 ? (
          <div className="py-8 text-center text-[var(--text-muted)] text-xs">
            {t("admin.mcp_page.tools_empty")}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5">
            {filteredTools.map((tool) => {
              const meta = TOOL_METADATA[tool.name];
              const isExpanded = Boolean(expandedTools[tool.name]);
              const snippetArgs =
                tool.name === "admin_crud"
                  ? { resource: selectedResource, action: "list", compact: true, max_items: 20 }
                  : meta?.exampleArgs ?? {};
              const snippetJson = buildMcpToolSnippet(tool.name, snippetArgs);
              const blockedByReadOnly = runtimeReadOnly && !tool.read_only_hint;

              return (
                <div
                  key={tool.name}
                  className="rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] hover:border-[var(--border-control)] transition-colors overflow-hidden"
                >
                  {/* Summary Row */}
                  <div className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/10 text-[var(--action-primary)] flex items-center justify-center shrink-0">
                          {tool.read_only_hint ? (
                            <ShieldCheck className="w-3.5 h-3.5" />
                          ) : (
                            <Wrench className="w-3.5 h-3.5" />
                          )}
                        </span>
                        <span className="font-semibold text-[13px] text-[var(--text-primary)]">
                          {meta?.zhTitle ?? tool.title ?? tool.name}
                        </span>
                        <code className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)]">
                          {tool.name}
                        </code>
                        <Badge
                          size="sm"
                          variant={tool.read_only_hint ? "success" : "warning"}
                        >
                          {tool.read_only_hint
                            ? t("admin.mcp_page.badge_readonly")
                            : t("admin.mcp_page.badge_mutating")}
                        </Badge>
                        {blockedByReadOnly && (
                          <Badge size="sm" variant="danger">
                            {t("admin.mcp_page.badge_blocked_readonly")}
                          </Badge>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <CopyButton
                        text={snippetJson}
                        size="sm"
                        variant="outline"
                        label={t("admin.mcp_page.copy_call_btn")}
                        onCopied={() => toast.success(t("ui.copied"))}
                      />
                      <button
                        type="button"
                        onClick={() => toggleExpand(tool.name)}
                        aria-expanded={isExpanded}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-control)] transition-colors cursor-pointer"
                      >
                        <span>
                          {isExpanded
                            ? t("admin.mcp_page.collapse_details")
                            : t("admin.mcp_page.expand_details")}
                        </span>
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Detail Drawer */}
                  {isExpanded && (
                    <div className="px-4 pb-4 pt-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 space-y-4">
                      {/* Params + Call JSON Example */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                        <div className="lg:col-span-6 space-y-2">
                          <span className="text-[11px] font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                            <Terminal className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                            <span>{t("admin.mcp_page.param_spec_title")}</span>
                          </span>
                          <div className="rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] bg-[var(--input-bg,var(--bg-paper))]">
                            {(meta?.params ?? []).map((p) => (
                              <div key={p.name} className="px-3 py-2 flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <code className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                                      {p.name}
                                    </code>
                                    {p.required && (
                                      <span className="text-[10px] text-[var(--status-danger)] font-medium">
                                        {t("admin.mcp_page.param_required")}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-[var(--text-muted)] mt-0.5">{p.desc}</p>
                                </div>
                                <span className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                                  {p.type}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="lg:col-span-6 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                              {t("admin.mcp_page.call_example_title")}
                            </span>
                            <CopyButton
                              text={snippetJson}
                              size="sm"
                              variant="ghost"
                              onCopied={() => toast.success(t("ui.copied"))}
                            />
                          </div>
                          <pre className="p-3 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] font-mono text-[11px] text-[var(--text-secondary)] overflow-x-auto leading-relaxed">
                            {snippetJson}
                          </pre>
                        </div>
                      </div>

                      {/* admin_action: Grouped Operations */}
                      {tool.name === "admin_action" && (
                        <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                              {t("admin.mcp_page.actions_catalog_title", String(filteredActions.length))}
                            </span>
                            <div className="flex items-center gap-1 flex-wrap">
                              {(["all", "diagnose", "llm", "platform", "agent"] as const).map((cat) => (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => setActionCategoryFilter(cat)}
                                  className={`px-2.5 py-1 rounded-full text-[11px] border transition-colors cursor-pointer ${
                                    actionCategoryFilter === cat
                                      ? "bg-[var(--action-primary)] text-[var(--action-on-primary)] border-[var(--action-primary)]"
                                      : "bg-[var(--input-bg,var(--bg-paper))] text-[var(--text-secondary)] border-[var(--border-decorative)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  {cat === "all" ? t("admin.mcp_page.action_cat_all") : ACTION_CATEGORY_LABELS[cat]}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                            {filteredActions.map((act) => {
                              const actSnippet = buildMcpToolSnippet("admin_action", act.exampleArgs);
                              return (
                                <div
                                  key={act.name}
                                  className="p-3 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] flex items-start justify-between gap-2"
                                >
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span
                                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                          act.readOnly
                                            ? "bg-emerald-500"
                                            : "bg-amber-500"
                                        }`}
                                        title={act.readOnly ? t("admin.mcp_page.badge_readonly") : t("admin.mcp_page.badge_mutating")}
                                      />
                                      <span className="text-xs font-medium text-[var(--text-primary)]">
                                        {act.label}
                                      </span>
                                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] text-[var(--text-muted)]">
                                        {ACTION_CATEGORY_LABELS[act.category]}
                                      </span>
                                      {runtimeReadOnly && !act.readOnly && (
                                        <span className="px-1.5 py-0.5 rounded bg-rose-500/12 text-rose-500 text-[10px] font-medium">
                                          {t("admin.mcp_page.badge_blocked_readonly")}
                                        </span>
                                      )}
                                    </div>
                                    <code className="block font-mono text-[10px] text-[var(--action-primary)] truncate">
                                      {act.name}
                                    </code>
                                    <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                                      {act.desc}
                                    </p>
                                  </div>
                                  <CopyButton
                                    text={actSnippet}
                                    size="icon"
                                    variant="ghost"
                                    className="h-7 w-7 shrink-0"
                                    onCopied={() => toast.success(t("ui.copied"))}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* admin_crud: Grouped 28 Managed Resources */}
                      {tool.name === "admin_crud" && visibleResourceCount > 0 && (
                        <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                              <Database className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                              <span>{t("admin.mcp_page.resources_section", String(visibleResourceCount))}</span>
                            </span>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            {(["llm", "platform", "agent"] as const).map((dom) => {
                              const items = groupedResources[dom];
                              if (items.length === 0) return null;
                              return (
                                <div
                                  key={dom}
                                  className="p-3 rounded-xl bg-[var(--input-bg,var(--bg-paper))] border border-[var(--border-subtle)] space-y-2"
                                >
                                  <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
                                    <span>{RESOURCE_DOMAIN_LABELS[dom]}</span>
                                    <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                                      {items.length}
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {items.map((res) => {
                                      const active = selectedResource === res.key;
                                      return (
                                        <button
                                          key={res.key}
                                          type="button"
                                          onClick={() => setSelectedResource(res.key)}
                                          className={`px-2 py-1 rounded-lg border text-left transition-colors cursor-pointer ${
                                            active
                                              ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--text-primary)]"
                                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-control)]"
                                          }`}
                                          title={res.key}
                                        >
                                          <span className="block text-[11px] font-medium leading-tight">
                                            {res.label}
                                          </span>
                                          <code className="block font-mono text-[9px] text-[var(--text-muted)]">
                                            {res.key}
                                          </code>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
