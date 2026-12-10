/**
 * @inklore/admin-console - 管理端统一 API 服务层
 * 严格遵循 Zero Hardcoding Contract 与 No Emoji Policy
 * 所有展示数据全部从真实后端 REST API 获取
 */

import { AuthSession, ApiClient, getOrCreateSharedSession } from "@inklore/transport";
import { PlatformTenantSummary } from "@inklore/contracts";

// 全局单例管理端 Session 与 Client（Vite HMR 下复用，避免修改代码丢登录态）
export const adminSession: AuthSession = getOrCreateSharedSession("admin");
const ADMIN_CLIENT_KEY = "__inkloreAdminClient";
const globalAdminStore = globalThis as Record<string, unknown>;
export const adminClient: ApiClient =
  (globalAdminStore[ADMIN_CLIENT_KEY] as ApiClient | undefined) ||
  (() => {
    const client = new ApiClient({ session: adminSession });
    globalAdminStore[ADMIN_CLIENT_KEY] = client;
    return client;
  })();

export async function fetchAdminTenants(): Promise<PlatformTenantSummary[]> {
  const result = await adminClient.request<undefined, PlatformTenantSummary[]>({
    operationId: "platform_listTenants",
    method: "GET",
    path: "/v1/platform/tenants",
  });
  return result.data;
}

// --- 类型契约定义 ---

export type ProviderProtocol = "openai" | "anthropic" | "gemini" | "typesafe";
export type ChannelProtocol =
  | "openai"
  | "responses"
  | "anthropic"
  | "gemini"
  | "interactions"
  | "typesafe";
export type LlmModelType = "llm" | "image" | "decision" | "embedding" | "rerank";

export interface LlmProvider {
  id: string;
  revision: number;
  code: string;
  title: string;
  protocol: ProviderProtocol;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface LlmModel {
  id: string;
  revision: number;
  provider_id: string;
  vendor: string;
  upstream_name: string;
  title: string;
  description?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  model_type: LlmModelType;
  capabilities: string[];
  supported_thinking_efforts?: string[];
  supported_service_tiers?: string[];
  default_thinking_effort?: string;
  default_service_tier?: string;
  context_window: number;
  max_output_tokens: number;
  max_input_tokens: number;
  embedding_dimensions: number | null;
  enabled: boolean;
  channel_count?: number;
  latest_pricing?: LlmPricing | null;
  created_at: string;
  updated_at: string;
}

export interface ModelBatchItem {
  provider_id: string;
  vendor: string;
  upstream_name: string;
  title: string;
  description?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  model_type: LlmModelType;
  capabilities: string[];
  supported_thinking_efforts?: string[];
  default_thinking_effort?: string;
  supported_service_tiers?: string[];
  default_service_tier?: string;
  context_window: number;
  max_output_tokens: number;
  embedding_dimensions?: number | null;
  enabled: boolean;
  currency?: "USD" | "CNY";
  expr_source?: string;
}

export interface ModelBatchInput {
  items: ModelBatchItem[];
}

export interface ModelBatchResult {
  items: LlmModel[];
  created_count: number;
}

export interface ChannelModelBinding {
  id: string;
  channel_id: string;
  model_id: string;
  protocol?: ChannelProtocol;
  upstream_model: string;
  priority: number;
  weight: number;
  enabled: boolean;
}

export interface ChannelModelBindingInput {
  model_id: string;
  protocol?: ChannelProtocol;
  upstream_model?: string;
  priority?: number;
  weight?: number;
  enabled?: boolean;
}

export interface LlmChannel {
  id: string;
  revision: number;
  provider_id: string;
  protocol?: ChannelProtocol;
  model_id?: string;
  model_ids?: string[];
  models?: ChannelModelBinding[];
  title: string;
  base_url: string;
  upstream_model?: string;
  priority: number;
  weight: number;
  rpm: number;
  concurrency: number;
  enabled: boolean;
  breaker_state: string;
  inflight: number;
  remaining_rpm: number;
  capacity_observed_at?: string | null;
  capacity_available: boolean;
  created_at: string;
  updated_at: string;
}

export interface SecretRef {
  kind: "env" | "secret_store" | "plain";
  locator: string;
  version: string;
}

export interface LlmKey {
  id: string;
  revision: number;
  channel_id: string;
  protocols: ChannelProtocol[];
  model_ids?: string[];
  title: string;
  secret_ref: SecretRef;
  weight: number;
  rpm: number;
  concurrency: number;
  enabled: boolean;
  fingerprint?: string | null;
  health: string;
  created_at: string;
  updated_at: string;
}

export interface LlmBudget {
  id: string;
  revision: number;
  daily_limit_micros: number;
  business_date: string;
  spent_micros: number;
  reserved_micros: number;
  remaining_micros: number;
  over_budget: boolean;
  currency: string;
  usd_to_cny_rate?: number;
  created_at: string;
  updated_at: string;
}

export interface LlmUsage {
  id: string;
  invocation_id: string;
  attempt: number;
  reservation_id: string;
  policy_version_id: string;
  model_id: string;
  channel_id?: string | null;
  key_id?: string | null;
  business_date: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cost_micros: number;
  currency: string;
  status: string;
  error_code?: string | null;
  duration_ms: number;
  trace_id: string;
  created_at: string;
  updated_at: string;
}

export interface PagedItems<T> {
  items: T[];
  has_more: boolean;
  next_cursor?: string | null;
}

export interface AgentDefinitionView {
  id: string;
  revision: number;
  definition_key: string;
  title: string;
  enabled: boolean;
  node_role?: string;
  is_orchestrator?: boolean;
  is_default_orchestrator?: boolean;
  default_workflow_id?: string | null;
  can_delegate?: boolean;
  system_instruction: string;
  tool_version_ids: string[];
  task_kinds: string[];
  current_version_id: string;
  version: number;
  publication_status: "draft" | "published";
  created_at: string;
  updated_at: string;
}

export interface AgentWorkflowView {
  id: string;
  revision: number;
  workflow_key: string;
  title: string;
  enabled: boolean;
  is_default?: boolean;
  scene?: "general" | "workspace" | "chapter" | string;
  manifest: {
    nodes: Array<{
      node_key: string;
      role: string;
      depends_on: string[];
      required: boolean;
      definition_version_id?: string;
      tool_version_id?: string;
      input_bindings: Array<{
        target_parameter: string;
        source_node: string;
        source_pointer: string;
      }>;
    }>;
  };
  current_version_id: string;
  version: number;
  manifest_hash: string;
  created_at: string;
  updated_at: string;
}

export interface AgentBuiltinToolView {
  tool_key: string;
  title: string;
  description: string;
  execution_status: string;
  side_effect: string;
  input_schema: unknown;
  output_schema: unknown;
}

export interface AgentToolView {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  tool_key: string;
  title: string;
  enabled: boolean;
  execution_status: "not_bound" | "available";
  input_schema: unknown;
  output_schema: unknown;
  side_effect: "read_only" | "transactional" | "external";
  approval_required: boolean;
  timeout_seconds: number;
  mcp_server_id?: string | null;
  remote_tool_name?: string | null;
  current_version_id: string;
  version: number;
}

export interface CreateAgentToolPayload {
  tool_key: string;
  title: string;
  side_effect: "read_only" | "transactional" | "external";
  approval_required: boolean;
  timeout_seconds: number;
  enabled: boolean;
  input_schema: unknown;
  output_schema: unknown;
}

export type AgentSearchProviderType =
  | "exa"
  | "anysearch"
  | "tavily"
  | "jina"
  | "bocha"
  | "firecrawl"
  | "serper"
  | "brave"
  | "searxng";

export interface AgentSearchProviderView {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  provider_type: AgentSearchProviderType;
  title: string;
  base_url: string;
  key_count: number;
  key_previews: string[];
  has_keys: boolean;
  priority: number;
  enabled: boolean;
}

export interface CreateAgentSearchProviderPayload {
  provider_type: AgentSearchProviderType;
  title: string;
  base_url: string;
  api_keys: string[];
  priority: number;
  enabled: boolean;
}

export type UpdateAgentSearchProviderPayload = CreateAgentSearchProviderPayload & {
  expected_revision: number;
};

export interface AgentSearchResultItem {
  title: string;
  snippet: string;
  url: string;
}

export interface AgentSearchTestAttempt {
  provider_type: string;
  title: string;
  ok: boolean;
  result_count: number;
  error?: string;
}

export interface AgentSearchTestResult {
  ok: boolean;
  query: string;
  provider: string;
  latency_ms: number;
  results: AgentSearchResultItem[];
  attempts: AgentSearchTestAttempt[];
  error?: string;
}

export interface TestAgentSearchProviderPayload {
  provider_id?: string;
  query: string;
  max_results?: number;
}

export type MCPServerMethod = "tools/list" | "tools/call" | "resources/list" | "resources/read";
export type MCPServerSecretKind = "env_ref" | "secret_store";

export interface MCPServerView {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  title: string;
  endpoint: string;
  env_ref: string;
  secret_kind: MCPServerSecretKind;
  has_secret: boolean;
  secret_fingerprint?: string;
  allowed_methods: MCPServerMethod[];
  enabled: boolean;
}

export interface CreateMCPServerPayload {
  title: string;
  endpoint: string;
  env_ref: string;
  secret_kind?: MCPServerSecretKind;
  secret?: string;
  allowed_methods: MCPServerMethod[];
  enabled: boolean;
}

export interface UpdateMCPServerPayload extends CreateMCPServerPayload {
  expected_revision: number;
}

export interface RemoteMCPToolSpec {
  name: string;
  title?: string;
  description?: string;
  input_schema: unknown;
  output_schema?: unknown;
  annotations?: Record<string, unknown>;
}

export interface RemoteMCPResourceSpec {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mime_type?: string;
}

export interface MCPDiscoveryResult {
  protocol_version: string;
  era: string;
  capabilities?: Record<string, unknown>;
  server_info?: Record<string, unknown>;
  tools: RemoteMCPToolSpec[];
  resources?: RemoteMCPResourceSpec[];
}

export interface MCPSyncToolsPayload {
  tool_names?: string[];
  tool_key_prefix?: string;
  side_effect?: "read_only" | "transactional" | "external";
  approval_required?: boolean;
  timeout_seconds?: number;
  enabled: boolean;
}

export interface MCPSyncToolsResult {
  mcp_server_id: string;
  protocol_version: string;
  synced_count: number;
  tools: AgentToolView[];
}

export interface AuditSafeChange {
  field: string;
  before?: string | null;
  after?: string | null;
}

export type PlatformLogSource = "project" | "audit";

export interface PlatformLogEntry {
  id: string;
  source: PlatformLogSource;
  created_at: string;
  level: string;
  request_id: string;
  trace_id: string;
  domain: string;
  event: string;
  operation: string;
  error_code: string;
  status: number | null;
  duration_ms: number | null;
  actor_id?: string | null;
  audience?: string | null;
  action?: string | null;
  outcome?: string | null;
  resource_id?: string | null;
  safe_changes: AuditSafeChange[];
}

// --- 请求函数封装 ---

async function collectAllCursorPages<T>(
  fetchPage: (cursor?: string) => Promise<PagedItems<T>>,
  maxPages = 50
): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;

  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(cursor);
    items.push(...(page.items || []));
    const next = page.has_more && page.next_cursor ? page.next_cursor : undefined;
    if (!next || seen.has(next)) {
      break;
    }
    seen.add(next);
    cursor = next;
  }

  return items;
}

export async function fetchLlmBudget(): Promise<LlmBudget | null> {
  const res = await adminClient.request<undefined, LlmBudget>({
    operationId: "admin.llm.getBudget",
    method: "GET",
    path: "/v1/llm/budget",
  });
  return res.data;
}

export async function fetchLlmProviders(): Promise<LlmProvider[]> {
  return collectAllCursorPages(async (cursor) => {
    const res = await adminClient.request<undefined, PagedItems<LlmProvider>>({
      operationId: "admin.llm.listProviders",
      method: "GET",
      path: "/v1/llm/providers",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    return res.data;
  });
}

export async function fetchLlmModels(): Promise<LlmModel[]> {
  return collectAllCursorPages(async (cursor) => {
    const res = await adminClient.request<undefined, PagedItems<LlmModel>>({
      operationId: "admin.llm.listModels",
      method: "GET",
      path: "/v1/llm/models",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    return res.data;
  });
}

export async function fetchLlmChannels(): Promise<LlmChannel[]> {
  return collectAllCursorPages(async (cursor) => {
    const res = await adminClient.request<undefined, PagedItems<LlmChannel>>({
      operationId: "admin.llm.listChannels",
      method: "GET",
      path: "/v1/llm/channels",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    return res.data;
  });
}

export async function fetchLlmKeys(): Promise<LlmKey[]> {
  return collectAllCursorPages(async (cursor) => {
    const res = await adminClient.request<undefined, PagedItems<LlmKey>>({
      operationId: "admin.llm.listKeys",
      method: "GET",
      path: "/v1/llm/keys",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    return res.data;
  });
}

export interface FetchLlmUsageOptions {
  limit?: number;
  date_from?: string;
  date_to?: string;
  paginateAll?: boolean;
}

export async function fetchLlmUsage(limitOrOpts: number | FetchLlmUsageOptions = 20): Promise<LlmUsage[]> {
  const opts: FetchLlmUsageOptions =
    typeof limitOrOpts === "number" ? { limit: limitOrOpts } : limitOrOpts;
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(opts.limit ?? 20) || 20));
  const fetchPage = async (cursor?: string) => {
    const query: Record<string, string | number> = { limit: safeLimit };
    if (opts.date_from) query.date_from = opts.date_from;
    if (opts.date_to) query.date_to = opts.date_to;
    if (cursor) query.cursor = cursor;
    const res = await adminClient.request<undefined, PagedItems<LlmUsage>>({
      operationId: "admin.llm.listUsage",
      method: "GET",
      path: "/v1/llm/usage",
      query,
    });
    return res.data;
  };
  if (!opts.paginateAll) {
    return (await fetchPage()).items;
  }
  return collectAllCursorPages(fetchPage, 20);
}

export interface CreateChannelPayload {
  provider_id: string;
  protocol?: ChannelProtocol;
  model_id?: string;
  model_ids?: string[];
  models?: ChannelModelBindingInput[];
  title: string;
  base_url: string;
  upstream_model?: string;
  priority?: number;
  weight?: number;
  rpm?: number;
  concurrency?: number;
  enabled?: boolean;
}

export interface UpdateChannelPayload extends CreateChannelPayload {
  expected_revision: number;
}

export async function createLlmChannel(payload: CreateChannelPayload): Promise<LlmChannel> {
  const res = await adminClient.request<CreateChannelPayload, LlmChannel>({
    operationId: "admin.llm.createChannel",
    method: "POST",
    path: "/v1/llm/channels",
    body: payload,
  });
  return res.data;
}

export async function updateLlmChannel(channelId: string, payload: UpdateChannelPayload): Promise<LlmChannel> {
  const res = await adminClient.request<UpdateChannelPayload, LlmChannel>({
    operationId: "admin.llm.updateChannel",
    method: "PUT",
    path: `/v1/llm/channels/${channelId}`,
    body: payload,
  });
  return res.data;
}

export async function deleteLlmChannel(channelId: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "admin.llm.deleteChannel",
    method: "DELETE",
    path: `/v1/llm/channels/${channelId}`,
    query: { expected_revision: expectedRevision },
  });
}

export interface UpstreamModelItem {
  id: string;
  name?: string;
  description?: string;
  owned_by?: string;
  vendor?: string;
  model_type?: LlmModelType | string;
  capabilities?: string[];
  supported_protocols?: string[];
  context_window?: number;
  max_output_tokens?: number;
  tags?: string[];
  suggested_expr_source?: string;
}

export interface FetchUpstreamModelsPayload {
  protocol: ChannelProtocol | string;
  base_url: string;
  api_key?: string;
}

export async function fetchUpstreamModels(payload: FetchUpstreamModelsPayload): Promise<UpstreamModelItem[]> {
  const res = await adminClient.request<FetchUpstreamModelsPayload, { items: UpstreamModelItem[] }>({
    operationId: "admin.llm.fetchUpstreamModels",
    method: "POST",
    path: "/v1/llm/upstream-models",
    body: payload,
  });
  if (!res.data || !Array.isArray(res.data.items)) {
    throw new Error("Invalid upstream models response");
  }
  return res.data.items;
}

export interface ChannelTestInput {
  channel_id?: string;
  protocol?: string;
  base_url?: string;
  api_key?: string;
  test_model?: string;
}

export interface ChannelTestUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

export interface ChannelTestResult {
  ok: boolean;
  status_code: number;
  latency_ms: number;
  endpoint: string;
  method?: string;
  model?: string;
  model_type?: string;
  protocol?: string;
  key_title?: string;
  key_source?: "stored_key" | "input_key" | "env_secret" | "none" | string;
  response_model?: string;
  response_preview?: string;
  upstream_request_id?: string;
  usage?: ChannelTestUsage;
  diagnostic_hint?: string;
  error_detail?: string;
  message: string;
}

export async function testLlmChannel(payload: ChannelTestInput): Promise<ChannelTestResult> {
  const res = await adminClient.request<ChannelTestInput, ChannelTestResult>({
    operationId: "admin.llm.testChannel",
    method: "POST",
    path: "/v1/llm/channels/test",
    body: payload,
  });
  return res.data;
}

export interface CreateKeyPayload {
  channel_id: string;
  protocols: ChannelProtocol[];
  model_ids?: string[];
  title: string;
  secret_ref?: Omit<SecretRef, "kind"> & { kind: "secret_store" };
  api_key?: string;
  weight: number;
  rpm: number;
  concurrency: number;
  enabled: boolean;
}

export interface UpdateKeyPayload extends CreateKeyPayload {
  expected_revision: number;
}

export async function createLlmKey(payload: CreateKeyPayload): Promise<LlmKey> {
  const res = await adminClient.request<CreateKeyPayload, LlmKey>({
    operationId: "admin.llm.createKey",
    method: "POST",
    path: "/v1/llm/keys",
    body: payload,
  });
  return res.data;
}

export async function updateLlmKey(keyId: string, payload: UpdateKeyPayload): Promise<LlmKey> {
  const res = await adminClient.request<UpdateKeyPayload, LlmKey>({
    operationId: "admin.llm.updateKey",
    method: "PUT",
    path: `/v1/llm/keys/${keyId}`,
    body: payload,
  });
  return res.data;
}

export async function deleteLlmKey(keyId: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "admin.llm.deleteKey",
    method: "DELETE",
    path: `/v1/llm/keys/${keyId}`,
    query: { expected_revision: expectedRevision },
  });
}

// --- Provider & Model CRUD ---

export interface CreateProviderPayload {
  code: string;
  title: string;
  protocol: ProviderProtocol;
  enabled: boolean;
}

export interface UpdateProviderPayload extends CreateProviderPayload {
  expected_revision: number;
}

export async function createLlmProvider(payload: CreateProviderPayload): Promise<LlmProvider> {
  const res = await adminClient.request<CreateProviderPayload, LlmProvider>({
    operationId: "admin.llm.createProvider",
    method: "POST",
    path: "/v1/llm/providers",
    body: payload,
  });
  return res.data;
}

export async function updateLlmProvider(providerId: string, payload: UpdateProviderPayload): Promise<LlmProvider> {
  const res = await adminClient.request<UpdateProviderPayload, LlmProvider>({
    operationId: "admin.llm.updateProvider",
    method: "PUT",
    path: `/v1/llm/providers/${providerId}`,
    body: payload,
  });
  return res.data;
}

export async function deleteLlmProvider(providerId: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "admin.llm.deleteProvider",
    method: "DELETE",
    path: `/v1/llm/providers/${providerId}`,
    query: { expected_revision: expectedRevision },
  });
}

export interface CreateModelPayload {
  provider_id: string;
  vendor: string;
  upstream_name: string;
  title: string;
  description?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  model_type: LlmModelType;
  capabilities: string[];
  supported_thinking_efforts?: string[];
  supported_service_tiers?: string[];
  default_thinking_effort?: string;
  default_service_tier?: string;
  context_window: number;
  max_output_tokens: number;
  embedding_dimensions?: number | null;
  enabled: boolean;
}

export interface UpdateModelPayload extends CreateModelPayload {
  expected_revision: number;
}

export async function createLlmModel(payload: CreateModelPayload): Promise<LlmModel> {
  const res = await adminClient.request<CreateModelPayload, LlmModel>({
    operationId: "admin.llm.createModel",
    method: "POST",
    path: "/v1/llm/models",
    body: payload,
  });
  return res.data;
}

export async function batchCreateLlmModels(payload: ModelBatchInput): Promise<ModelBatchResult> {
  const res = await adminClient.request<ModelBatchInput, ModelBatchResult>({
    operationId: "admin.llm.batchCreateModels",
    method: "POST",
    path: "/v1/llm/models/batch",
    body: payload,
  });
  return res.data;
}

export async function updateLlmModel(modelId: string, payload: UpdateModelPayload): Promise<LlmModel> {
  const res = await adminClient.request<UpdateModelPayload, LlmModel>({
    operationId: "admin.llm.updateModel",
    method: "PUT",
    path: `/v1/llm/models/${modelId}`,
    body: payload,
  });
  return res.data;
}

export interface CreatePricingPayload {
  model_id: string;
  channel_id?: string | null;
  protocol?: ChannelProtocol | null;
  currency: "USD" | "CNY";
  expr_source: string;
  input_micros_per_million?: number;
  output_micros_per_million?: number;
  cache_micros_per_million?: number;
  effective_at: string;
}

export interface PricingPreviewRequest {
  expr_source: string;
  protocol?: ChannelProtocol;
  input_tokens?: number;
  output_tokens?: number;
  cached_input_tokens?: number;
  cache_creation_5m_tokens?: number;
  cache_creation_1h_tokens?: number;
  image_input_tokens?: number;
  image_output_tokens?: number;
  image_count?: number;
  params?: Record<string, unknown>;
  group_ratio?: number;
  usd_to_cny_rate?: number;
}

export interface PricingPreviewResponse {
  valid: boolean;
  compiled_ast_hash: string;
  referenced_vars: string[];
  normalized_vars: Record<string, number>;
  matched_tier: string;
  request_multiplier: number;
  group_ratio: number;
  base_nano_usd: number;
  final_nano_usd: number;
  final_usd: number;
  cost_micros: number;
}

export async function createLlmPricing(payload: CreatePricingPayload): Promise<LlmPricing> {
  const res = await adminClient.request<CreatePricingPayload, LlmPricing>({
    operationId: "admin.llm.createPricing",
    method: "POST",
    path: "/v1/llm/pricing",
    body: payload,
  });
  return res.data;
}

export async function previewLlmPricing(payload: PricingPreviewRequest): Promise<PricingPreviewResponse> {
  const res = await adminClient.request<PricingPreviewRequest, PricingPreviewResponse>({
    operationId: "admin.llm.previewPricing",
    method: "POST",
    path: "/v1/llm/pricing/preview",
    body: payload,
  });
  return res.data;
}
export async function deleteLlmModel(modelId: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "admin.llm.deleteModel",
    method: "DELETE",
    path: `/v1/llm/models/${modelId}`,
    query: { expected_revision: expectedRevision },
  });
}

export async function fetchAgentDefinitions(): Promise<AgentDefinitionView[]> {
  const items: AgentDefinitionView[] = [];
  let cursor: string | undefined;
  for (;;) {
    const res = await adminClient.request<undefined, PagedItems<AgentDefinitionView>>({
      operationId: "admin.agent.listDefinitions",
      method: "GET",
      path: "/v1/agents/definitions",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    items.push(...res.data.items);
    if (!res.data.has_more || !res.data.next_cursor) return items;
    cursor = res.data.next_cursor;
  }
}

export async function fetchAgentWorkflows(): Promise<AgentWorkflowView[]> {
  const items: AgentWorkflowView[] = [];
  let cursor: string | undefined;
  for (;;) {
    const res = await adminClient.request<undefined, PagedItems<AgentWorkflowView>>({
      operationId: "admin.agent.listWorkflows",
      method: "GET",
      path: "/v1/agents/workflows",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    items.push(...res.data.items);
    if (!res.data.has_more || !res.data.next_cursor) return items;
    cursor = res.data.next_cursor;
  }
}


export interface CreateAgentDefinitionPayload {
  definition_key: string;
  title: string;
  enabled: boolean;
  node_role?: string;
  is_orchestrator?: boolean;
  is_default_orchestrator?: boolean;
  default_workflow_id?: string | null;
  system_instruction: string;
  tool_version_ids: string[];
  task_kinds: string[];
}

export interface UpdateAgentDefinitionPayload extends CreateAgentDefinitionPayload {
  expected_revision: number;
}

export async function createAgentDefinition(payload: CreateAgentDefinitionPayload): Promise<AgentDefinitionView> {
  const res = await adminClient.request<CreateAgentDefinitionPayload, AgentDefinitionView>({
    operationId: "admin.agent.createDefinition",
    method: "POST",
    path: "/v1/agents/definitions",
    body: payload,
  });
  return res.data;
}

export async function updateAgentDefinition(id: string, payload: UpdateAgentDefinitionPayload): Promise<AgentDefinitionView> {
  const res = await adminClient.request<UpdateAgentDefinitionPayload, AgentDefinitionView>({
    operationId: "admin.agent.updateDefinition",
    method: "PUT",
    path: `/v1/agents/definitions/${id}`,
    body: payload,
  });
  return res.data;
}

export async function deleteAgentDefinition(id: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "admin.agent.deleteDefinition",
    method: "DELETE",
    path: `/v1/agents/definitions/${id}`,
    query: { expected_revision: expectedRevision },
  });
}

export interface CreateAgentWorkflowPayload {
  workflow_key: string;
  title: string;
  enabled: boolean;
  is_default?: boolean;
  scene?: string;
  manifest: AgentWorkflowView["manifest"];
}

export interface UpdateAgentWorkflowPayload extends CreateAgentWorkflowPayload {
  expected_revision: number;
}

export async function createAgentWorkflow(payload: CreateAgentWorkflowPayload): Promise<AgentWorkflowView> {
  const res = await adminClient.request<CreateAgentWorkflowPayload, AgentWorkflowView>({
    operationId: "admin.agent.createWorkflow",
    method: "POST",
    path: "/v1/agents/workflows",
    body: payload,
  });
  return res.data;
}

export async function updateAgentWorkflow(id: string, payload: UpdateAgentWorkflowPayload): Promise<AgentWorkflowView> {
  const res = await adminClient.request<UpdateAgentWorkflowPayload, AgentWorkflowView>({
    operationId: "admin.agent.updateWorkflow",
    method: "PUT",
    path: `/v1/agents/workflows/${id}`,
    body: payload,
  });
  return res.data;
}

export async function deleteAgentWorkflow(id: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "admin.agent.deleteWorkflow",
    method: "DELETE",
    path: `/v1/agents/workflows/${id}`,
    query: { expected_revision: expectedRevision },
  });
}

// Only the server's registered handlers are shown here; this catalog is not tool configuration.
export async function fetchAgentBuiltinTools(): Promise<AgentBuiltinToolView[]> {
  const items: AgentBuiltinToolView[] = [];
  let cursor: string | undefined;
  for (;;) {
    const res = await adminClient.request<undefined, PagedItems<AgentBuiltinToolView>>({
      operationId: "agent_list_builtin_tools",
      method: "GET",
      path: "/v1/agents/builtin-tools",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    items.push(...res.data.items);
    if (!res.data.has_more || !res.data.next_cursor) return items;
    cursor = res.data.next_cursor;
  }
}

export async function fetchAgentTools(): Promise<AgentToolView[]> {
  const items: AgentToolView[] = [];
  let cursor: string | undefined;
  for (;;) {
    const res = await adminClient.request<undefined, PagedItems<AgentToolView>>({
      operationId: "agent_list_tools",
      method: "GET",
      path: "/v1/agents/tools",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    items.push(...res.data.items);
    if (!res.data.has_more || !res.data.next_cursor) return items;
    cursor = res.data.next_cursor;
  }
}

export async function createAgentTool(payload: CreateAgentToolPayload): Promise<AgentToolView> {
  const res = await adminClient.request<CreateAgentToolPayload, AgentToolView>({
    operationId: "agent_create_tool",
    method: "POST",
    path: "/v1/agents/tools",
    body: payload,
  });
  return res.data;
}

export async function fetchAgentSearchProviders(): Promise<AgentSearchProviderView[]> {
  const res = await adminClient.request<undefined, { items: AgentSearchProviderView[] }>({
    operationId: "agent_list_search_providers",
    method: "GET",
    path: "/v1/agents/search-providers",
  });
  return res.data.items ?? [];
}

export async function createAgentSearchProvider(
  payload: CreateAgentSearchProviderPayload,
): Promise<AgentSearchProviderView> {
  const res = await adminClient.request<CreateAgentSearchProviderPayload, AgentSearchProviderView>({
    operationId: "agent_create_search_provider",
    method: "POST",
    path: "/v1/agents/search-providers",
    body: payload,
  });
  return res.data;
}

export async function updateAgentSearchProvider(
  id: string,
  payload: UpdateAgentSearchProviderPayload,
): Promise<AgentSearchProviderView> {
  const res = await adminClient.request<UpdateAgentSearchProviderPayload, AgentSearchProviderView>({
    operationId: "agent_update_search_provider",
    method: "PUT",
    path: `/v1/agents/search-providers/${id}`,
    body: payload,
  });
  return res.data;
}

export async function deleteAgentSearchProvider(id: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "agent_delete_search_provider",
    method: "DELETE",
    path: `/v1/agents/search-providers/${id}`,
    query: { expected_revision: expectedRevision },
  });
}

export async function testAgentSearchProvider(
  payload: TestAgentSearchProviderPayload,
): Promise<AgentSearchTestResult> {
  const res = await adminClient.request<TestAgentSearchProviderPayload, AgentSearchTestResult>({
    operationId: "agent_test_search_provider",
    method: "POST",
    path: "/v1/agents/search-providers/test",
    body: payload,
  });
  return res.data;
}
export async function fetchMcpServers(): Promise<MCPServerView[]> {
  const items: MCPServerView[] = [];
  let cursor: string | undefined;
  for (;;) {
    const res = await adminClient.request<undefined, PagedItems<MCPServerView>>({
      operationId: "agent_list_mcp_servers",
      method: "GET",
      path: "/v1/agents/mcp-servers",
      query: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    items.push(...res.data.items);
    if (!res.data.has_more || !res.data.next_cursor) return items;
    cursor = res.data.next_cursor;
  }
}

export async function createMcpServer(payload: CreateMCPServerPayload): Promise<MCPServerView> {
  const res = await adminClient.request<CreateMCPServerPayload, MCPServerView>({
    operationId: "agent_create_mcp_server",
    method: "POST",
    path: "/v1/agents/mcp-servers",
    body: payload,
  });
  return res.data;
}

export async function updateMcpServer(id: string, payload: UpdateMCPServerPayload): Promise<MCPServerView> {
  const res = await adminClient.request<UpdateMCPServerPayload, MCPServerView>({
    operationId: "agent_update_mcp_server",
    method: "PUT",
    path: `/v1/agents/mcp-servers/${id}`,
    body: payload,
  });
  return res.data;
}

export async function deleteMcpServer(id: string, expectedRevision: number): Promise<void> {
  await adminClient.request<undefined, { id: string; deleted: boolean }>({
    operationId: "agent_delete_mcp_server",
    method: "DELETE",
    path: `/v1/agents/mcp-servers/${id}`,
    query: { expected_revision: expectedRevision },
  });
}

export async function discoverMcpServer(id: string): Promise<MCPDiscoveryResult> {
  const res = await adminClient.request<undefined, MCPDiscoveryResult>({
    operationId: "agent_discover_mcp_server",
    method: "POST",
    path: `/v1/agents/mcp-servers/${id}/discover`,
  });
  return res.data;
}

export async function syncMcpServerTools(id: string, payload: MCPSyncToolsPayload): Promise<MCPSyncToolsResult> {
  const res = await adminClient.request<MCPSyncToolsPayload, MCPSyncToolsResult>({
    operationId: "agent_sync_mcp_server_tools",
    method: "POST",
    path: `/v1/agents/mcp-servers/${id}/sync-tools`,
    body: payload,
  });
  return res.data;
}

export interface PlatformMcpToolSummary {
  name: string;
  title: string;
  description: string;
  read_only_hint: boolean;
  destructive_hint: boolean;
}

export interface PlatformMcpSettings {
  enabled: boolean;
  read_only: boolean;
  routing_headers: boolean;
  allowed_origins: string[];
  revision: number;
  updated_at?: string | null;
  runtime_enabled: boolean;
  runtime_read_only: boolean;
  runtime_routing_headers: boolean;
  runtime_allowed_origins: string[];
  server_name: string;
  server_version: string;
  latest_protocol_version: string;
  supported_protocol_versions: string[];
  endpoints: string[];
  tools: PlatformMcpToolSummary[];
  resources: string[];
}

export interface UpdatePlatformMcpSettingsInput {
  enabled: boolean;
  read_only: boolean;
  routing_headers: boolean;
  allowed_origins: string[];
  expected_revision: number;
}

export async function fetchPlatformMcpSettings(): Promise<PlatformMcpSettings> {
  const res = await adminClient.request<undefined, PlatformMcpSettings>({
    operationId: "platformGetMcpSettings",
    method: "GET",
    path: "/v1/platform/mcp-settings",
  });
  return res.data;
}

export async function updatePlatformMcpSettings(
  payload: UpdatePlatformMcpSettingsInput,
  idempotencyKey?: string
): Promise<PlatformMcpSettings> {
  const res = await adminClient.request<UpdatePlatformMcpSettingsInput, PlatformMcpSettings>({
    operationId: "platformUpdateMcpSettings",
    method: "PUT",
    path: "/v1/platform/mcp-settings",
    body: payload,
    idempotencyKey,
  });
  return res.data;
}

export interface PlatformMcpApiKey {
  id: string;
  name: string;
  key_prefix: string;
  read_only: boolean;
  user_id: string;
  created_by_name?: string;
  expires_at?: string | null;
  last_used_at?: string | null;
  revoked_at?: string | null;
  created_at: string;
}

export interface CreatePlatformMcpKeyInput {
  name: string;
  read_only: boolean;
  expires_in_days: number;
}

export interface CreatedPlatformMcpApiKey {
  key: PlatformMcpApiKey;
  api_key: string;
}

export async function fetchPlatformMcpKeys(): Promise<PlatformMcpApiKey[]> {
  const res = await adminClient.request<undefined, { items: PlatformMcpApiKey[] }>({
    operationId: "platformListMcpKeys",
    method: "GET",
    path: "/v1/platform/mcp-keys",
  });
  return res.data?.items ?? [];
}

export async function createPlatformMcpKey(
  payload: CreatePlatformMcpKeyInput
): Promise<CreatedPlatformMcpApiKey> {
  const res = await adminClient.request<CreatePlatformMcpKeyInput, CreatedPlatformMcpApiKey>({
    operationId: "platformCreateMcpKey",
    method: "POST",
    path: "/v1/platform/mcp-keys",
    body: payload,
  });
  return res.data;
}

export async function revokePlatformMcpKey(id: string): Promise<{ revoked: boolean }> {
  const res = await adminClient.request<undefined, { revoked: boolean }>({
    operationId: "platformRevokeMcpKey",
    method: "DELETE",
    path: `/v1/platform/mcp-keys/${encodeURIComponent(id)}`,
  });
  return res.data;
}

export interface PlatformLogQueryOptions {
  limit?: number;
  cursor?: string;
  source?: "all" | "project" | "audit";
  level?: string;
  domain?: string;
  operation?: string;
  action?: string;
  outcome?: string;
  trace_id?: string;
  request_id?: string;
  status_min?: number;
  search?: string;
  from?: string;
  to?: string;
}

export async function fetchPlatformLogs(query: PlatformLogQueryOptions = {}): Promise<PagedItems<PlatformLogEntry>> {
  const cleanQuery: Record<string, string | number> = {
    limit: query.limit ?? 20,
  };
  if (query.cursor) cleanQuery.cursor = query.cursor;
  if (query.source && query.source !== "all") cleanQuery.source = query.source;
  if (query.level) cleanQuery.level = query.level;
  if (query.domain) cleanQuery.domain = query.domain;
  if (query.operation) cleanQuery.operation = query.operation;
  if (query.action) cleanQuery.action = query.action;
  if (query.outcome) cleanQuery.outcome = query.outcome;
  if (query.trace_id) cleanQuery.trace_id = query.trace_id;
  if (query.request_id) cleanQuery.request_id = query.request_id;
  if (query.status_min != null) cleanQuery.status_min = query.status_min;
  if (query.search) cleanQuery.search = query.search;
  if (query.from) cleanQuery.from = query.from;
  if (query.to) cleanQuery.to = query.to;

  const res = await adminClient.request<undefined, PagedItems<PlatformLogEntry>>({
    operationId: "platformListLogs",
    method: "GET",
    path: "/v1/platform/logs",
    query: cleanQuery,
  });
  return res.data;
}

export interface PlatformLogSettings {
  log_level: "DEBUG" | "INFO" | "WARN" | "ERROR";
  retention_days: number;
  project_logs_enabled: boolean;
  revision: number;
  updated_at?: string;
  runtime_log_level: string;
  runtime_retention_days: number;
  runtime_project_logs_enabled: boolean;
}

export interface UpdatePlatformLogSettingsInput {
  log_level: "DEBUG" | "INFO" | "WARN" | "ERROR";
  retention_days: number;
  project_logs_enabled: boolean;
  expected_revision: number;
}

export interface PurgePlatformLogsInput {
  mode: "older_than_days" | "before" | "all";
  older_than_days?: number;
  before?: string;
  level?: string;
  domain?: string;
}

export interface PurgePlatformLogsResult {
  deleted_count: number;
  source: "project";
}

export async function fetchPlatformLogSettings(): Promise<PlatformLogSettings> {
  const res = await adminClient.request<undefined, PlatformLogSettings>({
    operationId: "platformGetLogSettings",
    method: "GET",
    path: "/v1/platform/logs/settings",
  });
  return res.data;
}

export async function updatePlatformLogSettings(
  input: UpdatePlatformLogSettingsInput,
  idempotencyKey = crypto.randomUUID()
): Promise<PlatformLogSettings> {
  const res = await adminClient.request<UpdatePlatformLogSettingsInput, PlatformLogSettings>({
    operationId: "platformUpdateLogSettings",
    method: "PUT",
    path: "/v1/platform/logs/settings",
    body: input,
    idempotencyKey,
  });
  return res.data;
}

export async function purgePlatformLogs(input: PurgePlatformLogsInput): Promise<PurgePlatformLogsResult> {
  const res = await adminClient.request<PurgePlatformLogsInput, PurgePlatformLogsResult>({
    operationId: "platformPurgeLogs",
    method: "POST",
    path: "/v1/platform/logs/purge",
    body: input,
  });
  return res.data;
}

export async function exportPlatformLogsNDJSON(options?: Omit<PlatformLogQueryOptions, "limit" | "cursor">): Promise<string> {
  const params = new URLSearchParams();
  if (options?.source && options.source !== "all") params.set("source", options.source);
  if (options?.level) params.set("level", options.level);
  if (options?.domain) params.set("domain", options.domain);
  if (options?.operation) params.set("operation", options.operation);
  if (options?.action) params.set("action", options.action);
  if (options?.outcome) params.set("outcome", options.outcome);
  if (options?.trace_id) params.set("trace_id", options.trace_id);
  if (options?.request_id) params.set("request_id", options.request_id);
  if (options?.status_min != null) params.set("status_min", String(options.status_min));
  if (options?.search) params.set("search", options.search);
  if (options?.from) params.set("from", options.from);
  if (options?.to) params.set("to", options.to);

  const initialEpoch = adminSession.getSessionEpoch();
  const expiresAt = adminSession.getSnapshot().accessExpiresAt;
  if (
    adminSession.getStatus() === "authenticated" &&
    (!adminSession.getAccessToken() || (expiresAt !== null && expiresAt <= Date.now() + 10_000))
  ) {
    try {
      await adminSession.refresh();
    } catch {
      // Fall through to 401 handling below.
    }
    if (adminSession.getSessionEpoch() !== initialEpoch) {
      throw new Error("auth.session_epoch_mismatch");
    }
  }

  const url = `/v1/platform/logs/export${params.toString() ? "?" + params.toString() : ""}`;
  const runFetch = () => {
    const token = adminSession.getAccessToken();
    const headers: Record<string, string> = {
      Accept: "application/x-ndjson, text/plain",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(url, {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
  };

  let res = await runFetch();
  if (res.status === 401) {
    if (adminSession.getSessionEpoch() !== initialEpoch) {
      throw new Error("auth.session_epoch_mismatch");
    }
    await adminSession.refresh();
    if (adminSession.getSessionEpoch() !== initialEpoch) {
      throw new Error("auth.session_epoch_mismatch");
    }
    res = await runFetch();
  }

  if (adminSession.getSessionEpoch() !== initialEpoch) {
    throw new Error("auth.session_epoch_mismatch");
  }
  if (!res.ok) {
    throw new Error(`Export failed with status ${res.status}`);
  }
  const text = await res.text();
  if (adminSession.getSessionEpoch() !== initialEpoch) {
    throw new Error("auth.session_epoch_mismatch");
  }
  return text;
}

// --- 租户成员与用户管理 API ---

export interface PlatformMember {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  user_id: string;
  email: string;
  display_name: string;
  roles: string[];
  status: "active" | "disabled";
}

export interface CreateMemberPayload {
  email: string;
  display_name: string;
  password: string;
  roles: string[];
}

export interface UpdateMemberPayload {
  expected_revision: number;
  roles: string[];
  status: "active" | "disabled";
}

export interface ResetPasswordPayload {
  expected_revision: number;
  new_password: string;
}

export interface RevisionCommandPayload {
  expected_revision: number;
}

export interface LlmPricing {
  id: string;
  revision?: number;
  model_id: string;
  channel_id?: string | null;
  protocol?: ChannelProtocol | null;
  currency: "USD" | "CNY";
  expr_source: string;
  compiled_ast_hash: string;
  input_micros_per_million?: number;
  output_micros_per_million?: number;
  cache_micros_per_million?: number;
  effective_at: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface BillingGroup {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  code: string;
  name: string;
  group_ratio: number;
  pre_consume_multiplier: number;
  is_default: boolean;
}

export interface BillingGroupInput {
  code: string;
  name: string;
  group_ratio: number;
  pre_consume_multiplier: number;
  is_default: boolean;
}

export interface BillingGroupUpdate extends BillingGroupInput {
  expected_revision: number;
}

export interface UserWallet {
  user_id: string;
  group_code: string;
  balance_nano_usd: number;
  total_recharged_nano_usd: number;
  total_consumed_nano_usd: number;
  status: "active" | "frozen";
  revision: number;
  updated_at: string;
}

export interface WalletTransaction {
  id: string;
  user_id: string;
  tx_kind:
    | "recharge"
    | "admin_adjust"
    | "pre_consume_hold"
    | "settle_refund"
    | "settle_extra_debit"
    | "release_hold";
  amount_nano_usd: number;
  balance_after_nano_usd: number;
  reference_id: string | null;
  note: string;
  created_at: string;
}

export interface WalletAdjustInput {
  delta_nano_usd: number;
  tx_kind?: "recharge" | "admin_adjust";
  group_code?: string;
  status?: "active" | "frozen";
  note?: string;
  expected_revision?: number;
}

export async function fetchPlatformMembers(limit = 50, cursor?: string): Promise<PagedItems<PlatformMember>> {
  const query: Record<string, number | string> = { limit };
  if (cursor) query.cursor = cursor;
  const res = await adminClient.request<undefined, PagedItems<PlatformMember>>({
    operationId: "admin.platform.listMembers",
    method: "GET",
    path: "/v1/platform/members",
    query,
  });
  return res.data;
}

export async function fetchAllPlatformMembers(): Promise<PlatformMember[]> {
  return collectAllCursorPages((cursor) => fetchPlatformMembers(100, cursor));
}

export async function fetchPlatformMember(memberId: string): Promise<PlatformMember> {
  const res = await adminClient.request<undefined, PlatformMember>({
    operationId: "admin.platform.getMember",
    method: "GET",
    path: `/v1/platform/members/${memberId}`,
  });
  return res.data;
}

export async function createPlatformMember(payload: CreateMemberPayload): Promise<PlatformMember> {
  const res = await adminClient.request<CreateMemberPayload, PlatformMember>({
    operationId: "admin.platform.createMember",
    method: "POST",
    path: "/v1/platform/members",
    body: payload,
  });
  return res.data;
}

export async function updatePlatformMember(memberId: string, payload: UpdateMemberPayload): Promise<PlatformMember> {
  const res = await adminClient.request<UpdateMemberPayload, PlatformMember>({
    operationId: "admin.platform.updateMember",
    method: "PUT",
    path: `/v1/platform/members/${memberId}`,
    body: payload,
  });
  return res.data;
}

export async function resetMemberPassword(memberId: string, payload: ResetPasswordPayload): Promise<PlatformMember> {
  const res = await adminClient.request<ResetPasswordPayload, PlatformMember>({
    operationId: "admin.platform.resetPassword",
    method: "POST",
    path: `/v1/platform/members/${memberId}/reset-password`,
    body: payload,
  });
  return res.data;
}

export async function revokeMemberSessions(
  memberId: string,
  payload: RevisionCommandPayload
): Promise<{ revoked_count: number; revision: number }> {
  const res = await adminClient.request<RevisionCommandPayload, { revoked_count: number; revision: number }>({
    operationId: "admin.platform.revokeSessions",
    method: "POST",
    path: `/v1/platform/members/${memberId}/revoke-sessions`,
    body: payload,
  });
  return res.data;
}

export async function deletePlatformMember(memberId: string): Promise<{ deleted: boolean }> {
  const res = await adminClient.request<undefined, { deleted: boolean }>({
    operationId: "admin.platform.deleteMember",
    method: "DELETE",
    path: `/v1/platform/members/${memberId}`,
  });
  return res.data;
}

export async function updateLlmBudget(payload: {
  daily_limit_micros: number;
  usd_to_cny_rate?: number;
  expected_revision: number;
}): Promise<LlmBudget> {
  const res = await adminClient.request<
    { daily_limit_micros: number; usd_to_cny_rate?: number; expected_revision: number },
    LlmBudget
  >({
    operationId: "admin.llm.updateBudget",
    method: "PUT",
    path: "/v1/llm/budget",
    body: payload,
  });
  return res.data;
}

export async function fetchLlmPricings(
  limit = 100,
  modelId?: string,
  channelId?: string
): Promise<LlmPricing[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit) || 100));
  const items: LlmPricing[] = [];
  let cursor: string | undefined;

  do {
    const query: Record<string, string | number> = { limit: safeLimit };
    if (modelId) query.model_id = modelId;
    if (channelId) query.channel_id = channelId;
    if (cursor) query.cursor = cursor;
    const res = await adminClient.request<undefined, PagedItems<LlmPricing>>({
      operationId: "admin.llm.listPricings",
      method: "GET",
      path: "/v1/llm/pricing",
      query,
    });
    items.push(...res.data.items);
    cursor = res.data.has_more && res.data.next_cursor ? res.data.next_cursor : undefined;
  } while (cursor);

  return items;
}

export interface ProtocolMeta {
  id: ChannelProtocol;
  provider_protocol: ProviderProtocol;
  endpoint_path: string;
  endpoints_by_model_type: Record<string, string>;
  supports_upstream_models: boolean;
  is_decision_endpoint: boolean;
  supports_service_tiers: boolean;
  supported_model_types: LlmModelType[];
}

export interface ModelTypeMeta {
  id: LlmModelType;
  zero_output_tokens: boolean;
  supports_vision: boolean;
  supports_thinking: boolean;
  supports_service_tiers: boolean;
  capabilities: string[];
}

export interface LlmCatalogMetadata {
  provider_protocols: ProviderProtocol[];
  channel_protocols: ProtocolMeta[];
  model_types: ModelTypeMeta[];
  thinking_efforts: string[];
  service_tiers: string[];
}

export async function fetchLlmProtocols(): Promise<LlmCatalogMetadata> {
  const res = await adminClient.request<undefined, LlmCatalogMetadata>({
    operationId: "admin.llm.listProtocols",
    method: "GET",
    path: "/v1/llm/protocols",
  });
  return res.data;
}

export async function listBillingGroups(limit = 100, cursor?: string): Promise<PagedItems<BillingGroup>> {
  const query: Record<string, string | number> = { limit };
  if (cursor) query.cursor = cursor;
  const res = await adminClient.request<undefined, PagedItems<BillingGroup>>({
    operationId: "admin.llm.listBillingGroups",
    method: "GET",
    path: "/v1/llm/billing-groups",
    query,
  });
  return res.data;
}

export async function listAllBillingGroups(): Promise<BillingGroup[]> {
  return collectAllCursorPages((cursor) => listBillingGroups(100, cursor));
}

export async function createBillingGroup(payload: BillingGroupInput): Promise<BillingGroup> {
  const res = await adminClient.request<BillingGroupInput, BillingGroup>({
    operationId: "admin.llm.createBillingGroup",
    method: "POST",
    path: "/v1/llm/billing-groups",
    body: payload,
  });
  return res.data;
}

export async function updateBillingGroup(groupId: string, payload: BillingGroupUpdate): Promise<BillingGroup> {
  const res = await adminClient.request<BillingGroupUpdate, BillingGroup>({
    operationId: "admin.llm.updateBillingGroup",
    method: "PUT",
    path: `/v1/llm/billing-groups/${groupId}`,
    body: payload,
  });
  return res.data;
}

export async function listWallets(
  limit = 100,
  cursor?: string,
  userId?: string
): Promise<PagedItems<UserWallet>> {
  const query: Record<string, string | number> = { limit };
  if (cursor) query.cursor = cursor;
  if (userId) query.user_id = userId;
  const res = await adminClient.request<undefined, PagedItems<UserWallet>>({
    operationId: "admin.llm.listWallets",
    method: "GET",
    path: "/v1/llm/wallets",
    query,
  });
  return res.data;
}

export async function listAllWallets(userId?: string): Promise<UserWallet[]> {
  return collectAllCursorPages((cursor) => listWallets(100, cursor, userId));
}

export async function listWalletTransactions(
  userId: string,
  limit = 50,
  cursor?: string
): Promise<PagedItems<WalletTransaction>> {
  const query: Record<string, string | number> = { limit };
  if (cursor) query.cursor = cursor;
  const res = await adminClient.request<undefined, PagedItems<WalletTransaction>>({
    operationId: "admin.llm.listWalletTransactions",
    method: "GET",
    path: `/v1/llm/wallets/${userId}/transactions`,
    query,
  });
  return res.data;
}

export async function adjustWallet(userId: string, payload: WalletAdjustInput): Promise<UserWallet> {
  const res = await adminClient.request<WalletAdjustInput, UserWallet>({
    operationId: "admin.llm.adjustWallet",
    method: "POST",
    path: `/v1/llm/wallets/${userId}/adjust`,
    body: payload,
  });
  return res.data;
}

export interface RouteSimulateInput {
  task_key?: string;
  model_id?: string;
  policy_version_id?: string;
  required_capabilities?: string[];
}

export interface RouteCandidateView {
  model_id: string;
  model_name: string;
  role: string;
  channel_id: string;
  channel_name: string;
  protocol: string;
  upstream_model: string;
  priority: number;
  weight: number;
  key_id?: string;
  key_health?: string;
  key_weight?: number;
  rpm?: number;
  concurrency?: number;
  breaker_open: boolean;
  eligible: boolean;
  skip_reason?: string;
}

export interface RouteSimulateResult {
  task_key?: string;
  policy_id?: string;
  policy_version_id?: string;
  policy_enabled?: boolean;
  primary_model_id?: string;
  fallback_model_ids?: string[];
  required_capabilities?: string[];
  selected_route?: RouteCandidateView | null;
  candidates: RouteCandidateView[];
  warnings?: string[];
}

export interface ChannelBreakerSnapshot {
  tenant_id?: string;
  Channel: string;
  Keys: number;
  OpenKeys: number;
  TripsTotal: number;
  scope?: string;
  open_models?: number;
  base_url?: string;
  base_url_open?: boolean;
}

export async function simulateLlmRoute(payload: RouteSimulateInput): Promise<RouteSimulateResult> {
  const res = await adminClient.request<RouteSimulateInput, RouteSimulateResult>({
    operationId: "admin.llm.simulateRoute",
    method: "POST",
    path: "/v1/llm/routes/simulate",
    body: payload,
  });
  return res.data;
}

export async function fetchLlmRouteBreakers(): Promise<ChannelBreakerSnapshot[]> {
  const res = await adminClient.request<undefined, { items?: ChannelBreakerSnapshot[] }>({
    operationId: "admin.llm.routeBreakers",
    method: "GET",
    path: "/v1/llm/routes/breakers",
  });
  return Array.isArray(res.data?.items) ? res.data.items : [];
}
