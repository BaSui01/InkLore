import type { LlmModel } from "@inklore/contracts";
import type { ModelCapabilitySpec, ServiceTier, ThinkingEffort } from "../types";

export const THINK_LABELS: Record<ThinkingEffort, string> = {
  off: "关闭",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极致",
};

export const TIER_LABELS: Record<ServiceTier, string> = {
  standard: "标准",
  fast: "快速",
  ultrafast: "极速",
};

/**
 * Converts backend LLM model definitions into ModelCapabilityCascade specs.
 */
export function toModelCapabilitySpecs(models: LlmModel[], fallbackId?: string): ModelCapabilitySpec[] {
  if (models.length === 0) {
    return [
      {
        id: fallbackId || "default",
        label: "默认推理模型",
        description: "后端默认路由模型",
        supportedThinkingEfforts: ["off", "low", "medium", "high"],
        supportedServiceTiers: ["standard", "fast"],
      },
    ];
  }
  const chatModels = models.filter(
    (m) => !m.model_type || m.model_type === "llm" || m.model_type === "decision",
  );
  const list = chatModels.length > 0 ? chatModels : models;
  const fmtK = (n?: number) => (n && n >= 1000 ? `${Math.round(n / 1000)}K` : n ? String(n) : "");
  return list.map((m) => {
    const ctxStr = fmtK(m.context_window);
    const outStr = fmtK(m.max_output_tokens);
    const specLine = [ctxStr ? `上下文 ${ctxStr}` : "", outStr ? `输出 ${outStr}` : ""].filter(Boolean).join(" · ");
    const backendThink = m.supported_thinking_efforts?.length ? m.supported_thinking_efforts : null;
    const backendTiers = m.supported_service_tiers?.length ? m.supported_service_tiers : null;
    const hasReasoningCap = m.capabilities?.includes("reasoning");
    return {
      id: m.id,
      label: m.title || m.name || m.id,
      description: specLine || m.provider || m.id,
      supportedThinkingEfforts: backendThink ?? (hasReasoningCap ? ["off", "low", "medium", "high"] : ["off"]),
      supportedServiceTiers: backendTiers ?? ["standard"],
    };
  });
}
