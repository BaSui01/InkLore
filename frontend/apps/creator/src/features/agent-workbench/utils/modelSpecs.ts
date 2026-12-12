import type { LlmModel } from "@inklore/contracts";
import type { ModelCapabilitySpec, ServiceTier, ThinkingEffort } from "../types";

export const ALL_THINKING_EFFORTS: readonly ThinkingEffort[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const ALL_SERVICE_TIERS: readonly ServiceTier[] = [
  "standard",
  "fast",
  "ultrafast",
];

export const THINK_LABELS: Record<ThinkingEffort, string> = {
  off: "关闭",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极致",
  max: "最大",
};

export const THINK_LABELS_EN: Record<ThinkingEffort, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

export const THINK_LEVEL_INDEX: Record<ThinkingEffort, number> = {
  off: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
};

const THINK_DESCS_ZH: Record<ThinkingEffort, string> = {
  off: "关闭深度推理，响应最快、成本最低",
  minimal: "极轻度推理校验，极低延迟",
  low: "轻度推理，适合润色与快速改写",
  medium: "平衡推理深度与速度（推荐）",
  high: "深度多步推演，适合主笔与复杂设定",
  xhigh: "超长链深度推演，适合复杂剧情一致性",
  max: "最大推理预算，全力攻克高难任务",
};

const THINK_DESCS_EN: Record<ThinkingEffort, string> = {
  off: "No reasoning tokens, fastest & lowest cost",
  minimal: "Minimal reasoning check, ultra-low latency",
  low: "Light reasoning for quick edits & polishing",
  medium: "Balanced reasoning quality and speed",
  high: "Deep multi-step reasoning for drafting & planning",
  xhigh: "Extended reasoning for complex plot consistency",
  max: "Maximum reasoning budget for hardest tasks",
};

export const TIER_LABELS: Record<ServiceTier, string> = {
  standard: "标准",
  fast: "快速",
  ultrafast: "极速",
};

export const TIER_LABELS_EN: Record<ServiceTier, string> = {
  standard: "Standard",
  fast: "Fast",
  ultrafast: "UltraFast",
};

export function getThinkingEffortLabel(effort: ThinkingEffort, lang: "zh" | "en" = "zh"): string {
  return lang === "en" ? (THINK_LABELS_EN[effort] ?? effort) : (THINK_LABELS[effort] ?? effort);
}

export function getThinkingEffortDesc(effort: ThinkingEffort, lang: "zh" | "en" = "zh"): string {
  return lang === "en" ? (THINK_DESCS_EN[effort] ?? "") : (THINK_DESCS_ZH[effort] ?? "");
}

export function getServiceTierLabel(tier: ServiceTier, lang: "zh" | "en" = "zh"): string {
  return lang === "en" ? (TIER_LABELS_EN[tier] ?? tier) : (TIER_LABELS[tier] ?? tier);
}

const VALID_THINKING_EFFORTS = new Set<ThinkingEffort>(ALL_THINKING_EFFORTS);
const VALID_SERVICE_TIERS = new Set<ServiceTier>(ALL_SERVICE_TIERS);

type CreatorProjectedModel = Omit<
  LlmModel,
  "supported_thinking_efforts" | "supported_service_tiers"
> & {
  vendor?: string;
  supports_vision?: boolean;
  max_input_tokens?: number;
  supported_thinking_efforts?: readonly string[];
  supported_service_tiers?: readonly string[];
  default_thinking_effort?: string;
  default_service_tier?: string;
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
  return mapFilteredModels(models, "llm");
}

/**
 * Converts backend discriminative decision models (`model_type === "decision"`) into specs.
 */
export function toDecisionModelSpecs(models: LlmModel[]): ModelCapabilitySpec[] {
  return mapFilteredModels(models, "decision");
}

function mapFilteredModels(
  models: LlmModel[],
  targetType: LlmModel["model_type"]
): ModelCapabilitySpec[] {
  if (!Array.isArray(models) || models.length === 0) {
    return [];
  }

  const chatModels = models.filter(
    (m) => m.model_type === targetType && m.enabled !== false && m.status !== "offline"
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

    const rawEffortSet = new Set<ThinkingEffort>(
      Array.isArray(m.supported_thinking_efforts)
        ? m.supported_thinking_efforts.filter((e): e is ThinkingEffort =>
            VALID_THINKING_EFFORTS.has(e as ThinkingEffort)
          )
        : []
    );
    const hasReasoningCap = Boolean(m.capabilities?.includes("reasoning"));
    const canonicalEfforts = ALL_THINKING_EFFORTS.filter((e) => rawEffortSet.has(e));
    const supportedThinkingEfforts: ThinkingEffort[] =
      canonicalEfforts.length > 0
        ? canonicalEfforts
        : hasReasoningCap
          ? ["off", "low", "medium", "high"]
          : ["off"];

    const rawTierSet = new Set<ServiceTier>(
      Array.isArray(m.supported_service_tiers)
        ? m.supported_service_tiers.filter((t): t is ServiceTier =>
            VALID_SERVICE_TIERS.has(t as ServiceTier)
          )
        : []
    );
    const canonicalTiers = ALL_SERVICE_TIERS.filter((t) => rawTierSet.has(t));
    const supportedServiceTiers: ServiceTier[] =
      canonicalTiers.length > 0 ? canonicalTiers : ["standard"];

    const rawDefaultEffort = m.default_thinking_effort as ThinkingEffort | undefined;
    const defaultThinkingEffort =
      rawDefaultEffort && supportedThinkingEfforts.includes(rawDefaultEffort)
        ? rawDefaultEffort
        : undefined;

    const rawDefaultTier = m.default_service_tier as ServiceTier | undefined;
    const defaultServiceTier =
      rawDefaultTier && supportedServiceTiers.includes(rawDefaultTier)
        ? rawDefaultTier
        : undefined;

    const provider = m.provider || m.vendor;

    const specParts = [
      maxInputTokens > 0 ? `输入 ${formatTokenCount(maxInputTokens)}` : "",
      maxOutputTokens > 0 ? `输出 ${formatTokenCount(maxOutputTokens)}` : "",
      contextWindow > 0 ? `窗口 ${formatTokenCount(contextWindow)}` : "",
    ].filter(Boolean);

    return {
      id: m.id,
      label: m.title || m.name || m.id,
      provider,
      upstreamName: m.upstream_name || m.name,
      description: specParts.join(" · ") || provider || m.id,
      contextWindow,
      maxInputTokens,
      maxOutputTokens,
      supportsVision,
      supportedThinkingEfforts,
      supportedServiceTiers,
      defaultThinkingEffort,
      defaultServiceTier,
    };
  });
}
