/**
 * @inklore/admin-console - Deterministic model capability & specification helpers.
 * Strictly reads explicit model_type, capabilities, and metadata with zero name-substring heuristics.
 */

import type { ChannelProtocol, LlmModelType, ProviderProtocol } from "../api/adminApi";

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
