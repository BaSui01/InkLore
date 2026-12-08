import type { LlmModel } from "@inklore/contracts";
import type { ModelCapabilitySpec, ServiceTier, ThinkingEffort } from "../types";

export const THINK_LABELS: Record<ThinkingEffort, string> = {
  off: "关闭",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极致",
  max: "最大",
};

export const TIER_LABELS: Record<ServiceTier, string> = {
  standard: "标准",
  fast: "快速",
  ultrafast: "极速",
};

const VALID_THINKING_EFFORTS = new Set<ThinkingEffort>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const VALID_SERVICE_TIERS = new Set<ServiceTier>(["standard", "fast", "ultrafast"]);

type CreatorProjectedModel = Omit<
  LlmModel,
  "supported_thinking_efforts" | "supported_service_tiers"
> & {
  supports_vision?: boolean;
  max_input_tokens?: number;
  supported_thinking_efforts?: readonly string[];
  supported_service_tiers?: readonly string[];
};

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    const k = tokens / 1000;
    return Number.isInteger(k) ? `${k}K` : `${Math.round(k)}K`;
  }
  return String(tokens);
}

/**
 * Validates the model token ternary invariant:
 * context_window >= 2, max_output_tokens >= 1, max_output_tokens < context_window,
 * max_input_tokens >= 1, and max_input_tokens === context_window - max_output_tokens.
 */
export function isValidModelTernarySpec(
  spec: Pick<ModelCapabilitySpec, "contextWindow" | "maxInputTokens" | "maxOutputTokens">
): boolean {
  return (
    spec.contextWindow >= 2 &&
    spec.maxOutputTokens >= 1 &&
    spec.maxOutputTokens < spec.contextWindow &&
    spec.maxInputTokens >= 1 &&
    spec.maxInputTokens === spec.contextWindow - spec.maxOutputTokens
  );
}

/**
 * Converts backend LLM model definitions into ModelCapabilityCascade specs.
 * Only active `model_type === "llm"` models are returned; never fabricates defaults
 * or substitutes image/decision/embedding/rerank models.
 */
export function toModelCapabilitySpecs(models: LlmModel[]): ModelCapabilitySpec[] {
  if (!Array.isArray(models) || models.length === 0) {
    return [];
  }

  const chatModels = models.filter(
    (m) => m.model_type === "llm" && m.enabled !== false && m.status !== "offline"
  );

  return chatModels.map((raw) => {
    const m = raw as CreatorProjectedModel;
    const contextWindow =
      typeof m.context_window === "number" && Number.isFinite(m.context_window) && m.context_window > 0
        ? m.context_window
        : 0;
    const maxOutputTokens =
      typeof m.max_output_tokens === "number" && Number.isFinite(m.max_output_tokens) && m.max_output_tokens > 0
        ? m.max_output_tokens
        : 0;
    const maxInputTokens =
      typeof m.max_input_tokens === "number" && Number.isFinite(m.max_input_tokens) && m.max_input_tokens > 0
        ? m.max_input_tokens
        : contextWindow > maxOutputTokens
          ? contextWindow - maxOutputTokens
          : 0;

    const supportsVision = Boolean(m.supports_vision ?? m.capabilities?.includes("vision"));

    const rawEfforts = Array.isArray(m.supported_thinking_efforts)
      ? m.supported_thinking_efforts.filter((e): e is ThinkingEffort =>
          VALID_THINKING_EFFORTS.has(e as ThinkingEffort)
        )
      : [];
    const hasReasoningCap = Boolean(m.capabilities?.includes("reasoning"));
    const supportedThinkingEfforts: ThinkingEffort[] =
      rawEfforts.length > 0
        ? rawEfforts
        : hasReasoningCap
          ? ["off", "low", "medium", "high"]
          : ["off"];

    const rawTiers = Array.isArray(m.supported_service_tiers)
      ? m.supported_service_tiers.filter((t): t is ServiceTier =>
          VALID_SERVICE_TIERS.has(t as ServiceTier)
        )
      : [];
    const supportedServiceTiers: ServiceTier[] = rawTiers.length > 0 ? rawTiers : ["standard"];

    const specParts = [
      maxInputTokens > 0 ? `输入 ${formatTokenCount(maxInputTokens)}` : "",
      maxOutputTokens > 0 ? `输出 ${formatTokenCount(maxOutputTokens)}` : "",
      contextWindow > 0 ? `窗口 ${formatTokenCount(contextWindow)}` : "",
    ].filter(Boolean);

    return {
      id: m.id,
      label: m.title || m.name || m.id,
      description: specParts.join(" · ") || m.provider || m.id,
      contextWindow,
      maxInputTokens,
      maxOutputTokens,
      supportsVision,
      supportedThinkingEfforts,
      supportedServiceTiers,
    };
  });
}
