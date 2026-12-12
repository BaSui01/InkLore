/**
 * @inklore/admin-console - Deterministic model capability & specification helpers.
 * Strictly reads explicit model_type, capabilities, and metadata with zero name-substring heuristics.
 */

import type {
  ChannelProtocol,
  LlmModel,
  LlmModelType,
  LlmPricing,
  ProviderProtocol,
  UpdateModelPayload,
} from "../api/adminApi";

export type ModelType = LlmModelType;
export type ThinkingEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ServiceTier = "standard" | "fast" | "ultrafast";
export type ImageApiMode = "openai_images" | "responses_tool" | "gemini_content" | "gemini_predict";
export type RerankWireFormat = "cohere_v2" | "openai_v1" | "voyage_v1";
export type GeminiThinkingMode = "level" | "budget";

export const MODEL_TYPES: readonly ModelType[] = ["llm", "image", "decision", "embedding", "rerank"];

export const IMAGE_API_MODES: readonly ImageApiMode[] = [
  "openai_images",
  "responses_tool",
  "gemini_content",
  "gemini_predict",
];

export const RERANK_WIRE_FORMATS: readonly RerankWireFormat[] = [
  "cohere_v2",
  "openai_v1",
  "voyage_v1",
];

export const EMBEDDING_DIMENSION_PRESETS = [256, 512, 1024, 1536, 3072] as const;

export interface ModelTypeOption {
  id: ModelType;
  labelKey: string;
  descKey: string;
}

export const MODEL_TYPE_OPTIONS: ModelTypeOption[] = [
  { id: "llm", labelKey: "admin.models.type_text", descKey: "admin.models.type_text_desc" },
  { id: "image", labelKey: "admin.models.type_image", descKey: "admin.models.type_image_desc" },
  { id: "decision", labelKey: "admin.models.type_decision", descKey: "admin.models.type_decision_desc" },
  { id: "embedding", labelKey: "admin.models.type_embedding", descKey: "admin.models.type_embedding_desc" },
  { id: "rerank", labelKey: "admin.models.type_rerank", descKey: "admin.models.type_rerank_desc" },
];

export const THINKING_EFFORT_OPTIONS: Array<{ id: ThinkingEffort; labelKey: string }> = [
  { id: "off", labelKey: "admin.models.thinking_off" },
  { id: "minimal", labelKey: "admin.models.thinking_minimal" },
  { id: "low", labelKey: "admin.models.thinking_low" },
  { id: "medium", labelKey: "admin.models.thinking_medium" },
  { id: "high", labelKey: "admin.models.thinking_high" },
  { id: "xhigh", labelKey: "admin.models.thinking_xhigh" },
  { id: "max", labelKey: "admin.models.thinking_max" },
];

export const SERVICE_TIER_OPTIONS: Array<{ id: ServiceTier; labelKey: string }> = [
  { id: "standard", labelKey: "admin.models.tier_standard" },
  { id: "fast", labelKey: "admin.models.tier_fast" },
  { id: "ultrafast", labelKey: "admin.models.tier_ultrafast" },
];

export function parseExplicitModelType(modelType?: string | null): ModelType | null {
  if (!modelType) return null;
  const trimmed = modelType.trim();
  if ((MODEL_TYPES as readonly string[]).includes(trimmed)) {
    return trimmed as ModelType;
  }
  return null;
}

export function hasCapability(capabilities: readonly string[] | undefined, target: string): boolean {
  return Array.isArray(capabilities) && capabilities.includes(target);
}

export function hasVisionCapability(capabilities: readonly string[] | undefined): boolean {
  return hasCapability(capabilities, "vision");
}

export function supportsVisionForModelType(modelType: ModelType | null): boolean {
  return modelType !== null && modelType !== "rerank";
}

export function requiresZeroOutputTokens(modelType: ModelType | null): boolean {
  return modelType === "decision" || modelType === "embedding" || modelType === "rerank";
}

export function computeMaxInputTokens(contextWindow: number, maxOutputTokens: number): number | null {
  if (!Number.isInteger(contextWindow) || !Number.isInteger(maxOutputTokens)) {
    return null;
  }
  return contextWindow - maxOutputTokens;
}

export function readMetadataString(
  metadata: Record<string, unknown> | undefined | null,
  key: string
): string {
  if (!metadata || typeof metadata !== "object") return "";
  const val = metadata[key];
  return typeof val === "string" ? val.trim() : "";
}

export function readMetadataBoolean(
  metadata: Record<string, unknown> | undefined | null,
  key: string
): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  return metadata[key] === true;
}

export function isProviderCompatibleWithModelType(
  providerProtocol: ProviderProtocol | string | undefined,
  modelType: ModelType
): boolean {
  switch ((providerProtocol || "").trim().toLowerCase()) {
    case "openai":
      return true;
    case "anthropic":
      return modelType === "llm";
    case "gemini":
      return (
        modelType === "llm" ||
        modelType === "image" ||
        modelType === "decision" ||
        modelType === "embedding"
      );
    case "typesafe":
      return modelType === "decision";
    default:
      return false;
  }
}

export function compatibleChannelProtocolsForModelType(modelType: ModelType): ChannelProtocol[] {
  switch (modelType) {
    case "llm":
      return ["openai", "responses", "anthropic", "gemini", "interactions"];
    case "image":
      return ["openai", "responses", "gemini", "interactions"];
    case "decision":
      return ["openai", "gemini", "typesafe"];
    case "embedding":
      return ["openai", "gemini"];
    case "rerank":
      return ["openai"];
  }
}

export interface ComposeCapabilitiesOptions {
  modelType: ModelType;
  vision?: boolean;
  tools?: boolean;
  structured?: boolean;
  reasoning?: boolean;
}

export function composeModelCapabilities(options: ComposeCapabilitiesOptions): string[] {
  switch (options.modelType) {
    case "llm": {
      const caps = ["text"];
      if (options.vision) caps.push("vision");
      if (options.tools) caps.push("tools");
      if (options.structured) caps.push("structured");
      if (options.reasoning) caps.push("reasoning");
      return caps;
    }
    case "image":
      return options.vision ? ["image", "vision"] : ["image"];
    case "decision":
      return options.vision ? ["decision", "vision"] : ["decision"];
    case "embedding":
      return options.vision ? ["embedding", "vision"] : ["embedding"];
    case "rerank":
      return ["rerank"];
  }
}

export const EXPR_TEMPLATE_OPTIONS = [
  {
    id: "",
    label: "--",
    expr: "",
  },
  {
    id: "llm_openai",
    label: "LLM (OpenAI)",
    expr: 'v1:tier("default", p*2.5 + cr*0.25 + c*10)',
  },
  {
    id: "llm_claude",
    label: "LLM (Claude Tiered)",
    expr: 'v1:(len > 200000 ? tier("gt_200k", p*6 + cr*0.6 + cc*7.5 + cc1h*12 + c*22.5) : tier("base", p*3 + cr*0.3 + cc*3.75 + cc1h*6 + c*15))',
  },
  {
    id: "image_per_image",
    label: "Image (Per Image)",
    expr: 'v1:tier("per_image", fixed(0.04) * image_count)',
  },
  {
    id: "decision",
    label: "Decision (Zero Output)",
    expr: 'v1:tier("system_one", p*0.10 + img*0.10)',
  },
  {
    id: "embedding",
    label: "Embedding",
    expr: 'v1:tier("embedding", p*0.13)',
  },
  {
    id: "rerank",
    label: "Rerank",
    expr: 'v1:tier("rerank", p*0.05)',
  },
] as const;

export function formatTokenShort(tokens: number): string {
  if (!Number.isFinite(tokens)) return "-";
  if (tokens === 0) return "0";
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (tokens >= 1024) {
    return `${Math.round(tokens / 1024)}K`;
  }
  return String(tokens);
}

export function resolveChannelRoutePricing(
  pricings: readonly LlmPricing[],
  modelId: string,
  channelId: string,
  routeProtocol: ChannelProtocol
): LlmPricing | null {
  const candidates = pricings.filter(
    (p) => p.model_id === modelId && p.channel_id === channelId
  );
  if (candidates.length === 0) return null;

  const normRouteProto = routeProtocol.trim().toLowerCase();
  const exactProto = candidates
    .filter((p) => (p.protocol || "").trim().toLowerCase() === normRouteProto)
    .sort((a, b) => b.version - a.version);
  if (exactProto.length > 0) return exactProto[0];

  const channelWide = candidates
    .filter((p) => !p.protocol)
    .sort((a, b) => b.version - a.version);
  return channelWide[0] || null;
}

export function buildModelUpdatePayload(
  model: LlmModel,
  overrides: Partial<UpdateModelPayload> & { fallbackVendor?: string }
): UpdateModelPayload {
  const { fallbackVendor, ...rest } = overrides;
  const vendor = (rest.vendor ?? model.vendor ?? fallbackVendor ?? "").trim();
  return {
    expected_revision: model.revision,
    provider_id: model.provider_id,
    vendor,
    upstream_name: model.upstream_name,
    title: model.title,
    description: model.description ?? "",
    tags: model.tags ?? [],
    metadata: model.metadata ?? {},
    model_type: model.model_type,
    capabilities: model.capabilities,
    supported_thinking_efforts: model.supported_thinking_efforts?.length
      ? model.supported_thinking_efforts
      : ["off"],
    default_thinking_effort: model.default_thinking_effort || "off",
    supported_service_tiers: model.supported_service_tiers?.length
      ? model.supported_service_tiers
      : ["standard"],
    default_service_tier: model.default_service_tier || "standard",
    context_window: model.context_window,
    max_output_tokens: model.max_output_tokens,
    embedding_dimensions: model.embedding_dimensions ?? null,
    enabled: model.enabled,
    ...rest,
  };
}
