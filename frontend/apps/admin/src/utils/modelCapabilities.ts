export type ModelType =
  | "text"
  | "decision"
  | "image"
  | "embedding"
  | "rerank"
  | "video"
  | "audio";

export type ThinkingEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ServiceTier = "standard" | "fast" | "ultrafast";

export interface ModelTypeOption {
  id: ModelType;
  labelKey: string;
  fallbackLabel: string;
  descKey: string;
}

export const MODEL_TYPE_OPTIONS: ModelTypeOption[] = [
  { id: "text", labelKey: "admin.models.type_text", fallbackLabel: "文本大模型 (LLM)", descKey: "admin.models.type_text_desc" },
  { id: "decision", labelKey: "admin.models.type_decision", fallbackLabel: "决策与路由模型", descKey: "admin.models.type_decision_desc" },
  { id: "image", labelKey: "admin.models.type_image", fallbackLabel: "图片生成模型", descKey: "admin.models.type_image_desc" },
  { id: "embedding", labelKey: "admin.models.type_embedding", fallbackLabel: "向量嵌入模型", descKey: "admin.models.type_embedding_desc" },
  { id: "rerank", labelKey: "admin.models.type_rerank", fallbackLabel: "检索重排模型", descKey: "admin.models.type_rerank_desc" },
  { id: "video", labelKey: "admin.models.type_video", fallbackLabel: "视频生成模型", descKey: "admin.models.type_video_desc" },
  { id: "audio", labelKey: "admin.models.type_audio", fallbackLabel: "语音合成/识别模型", descKey: "admin.models.type_audio_desc" },
];

export const THINKING_EFFORT_OPTIONS: Array<{ id: ThinkingEffort; label: string }> = [
  { id: "off", label: "关闭" },
  { id: "minimal", label: "极低" },
  { id: "low", label: "低" },
  { id: "medium", label: "中" },
  { id: "high", label: "高" },
  { id: "xhigh", label: "极致" },
  { id: "max", label: "上限" },
];

export const SERVICE_TIER_OPTIONS: Array<{ id: ServiceTier; label: string }> = [
  { id: "standard", label: "标准" },
  { id: "fast", label: "快速" },
  { id: "ultrafast", label: "极速" },
];

export interface FlagshipModelPreset {
  id: string;
  upstreamName: string;
  title: string;
  primaryType: ModelType;
  supportsVision: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  thinkingEfforts: ThinkingEffort[];
  defaultThinking: ThinkingEffort;
  serviceTiers: ServiceTier[];
  defaultTier: ServiceTier;
}

export const FLAGSHIP_MODEL_PRESETS_2026: FlagshipModelPreset[] = [
  {
    id: "claude-opus-5-5", upstreamName: "claude-opus-5-5", title: "Claude Opus 5.5",
    primaryType: "text", supportsVision: true, contextWindow: 1000000, maxOutputTokens: 128000,
    thinkingEfforts: ["low", "medium", "high", "xhigh"], defaultThinking: "medium",
    serviceTiers: ["standard", "fast"], defaultTier: "standard",
  },
  {
    id: "claude-sonnet-5-5", upstreamName: "claude-sonnet-5-5", title: "Claude Sonnet 5.5",
    primaryType: "text", supportsVision: true, contextWindow: 1000000, maxOutputTokens: 128000,
    thinkingEfforts: ["off", "low", "medium", "high"], defaultThinking: "high",
    serviceTiers: ["standard", "fast"], defaultTier: "fast",
  },
  {
    id: "gemini-4-neon", upstreamName: "gemini-4-neon", title: "Gemini 4 Neon",
    primaryType: "text", supportsVision: true, contextWindow: 1048576, maxOutputTokens: 65536,
    thinkingEfforts: ["low", "medium", "high", "xhigh"], defaultThinking: "high",
    serviceTiers: ["standard", "fast"], defaultTier: "standard",
  },
  {
    id: "gemini-4-hydrogen", upstreamName: "gemini-4-hydrogen", title: "Gemini 4 Hydrogen",
    primaryType: "text", supportsVision: true, contextWindow: 1048576, maxOutputTokens: 65536,
    thinkingEfforts: ["low", "medium", "high", "xhigh"], defaultThinking: "high",
    serviceTiers: ["standard", "fast", "ultrafast"], defaultTier: "fast",
  },
  {
    id: "gpt-5.5", upstreamName: "gpt-5.5", title: "GPT-5.5",
    primaryType: "text", supportsVision: true, contextWindow: 1050000, maxOutputTokens: 128000,
    thinkingEfforts: ["off", "low", "medium", "high", "xhigh"], defaultThinking: "medium",
    serviceTiers: ["standard", "fast"], defaultTier: "standard",
  },
  {
    id: "deepseek-v4-pro", upstreamName: "deepseek-v4-pro", title: "DeepSeek-V4-Pro",
    primaryType: "text", supportsVision: false, contextWindow: 1000000, maxOutputTokens: 384000,
    thinkingEfforts: ["off", "low", "high", "xhigh"], defaultThinking: "high",
    serviceTiers: ["standard"], defaultTier: "standard",
  },
  {
    id: "deepseek-flash", upstreamName: "deepseek-flash", title: "DeepSeek-V4.1-Flash",
    primaryType: "text", supportsVision: true, contextWindow: 1000000, maxOutputTokens: 384000,
    thinkingEfforts: ["off", "low", "high", "xhigh"], defaultThinking: "high",
    serviceTiers: ["standard", "fast"], defaultTier: "fast",
  },
  {
    id: "claude-haiku-5-5", upstreamName: "claude-haiku-5-5", title: "Claude Haiku 5.5 (决策)",
    primaryType: "decision", supportsVision: true, contextWindow: 1000000, maxOutputTokens: 128000,
    thinkingEfforts: ["off", "low", "medium"], defaultThinking: "off",
    serviceTiers: ["standard", "fast", "ultrafast"], defaultTier: "ultrafast",
  },
];

export function toBackendModelType(primaryType: ModelType): string {
  return primaryType === "text" ? "llm" : primaryType;
}

export function fromBackendModelType(modelType?: string): ModelType | null {
  if (!modelType) return null;
  if (modelType === "llm") return "text";
  if (["decision", "image", "embedding", "rerank", "video", "audio"].includes(modelType)) {
    return modelType as ModelType;
  }
  return null;
}

export interface ResolvedModelClassification {
  primaryType: ModelType;
  supportsVision: boolean;
}

export function resolveModelClassification(
  caps: string[] = [],
  modelName: string = "",
  backendModelType?: string
): ResolvedModelClassification {
  const set = new Set(caps);
  const lowerName = modelName.toLowerCase();
  const explicitType = fromBackendModelType(backendModelType);

  let primaryType: ModelType = explicitType || "text";
  if (!explicitType) {
    if (set.has("decision")) primaryType = "decision";
    else if (set.has("embedding") || lowerName.includes("embedding")) primaryType = "embedding";
    else if (set.has("rerank") || lowerName.includes("rerank")) primaryType = "rerank";
    else if (set.has("image") || lowerName.includes("dall-e") || lowerName.includes("imagen") || lowerName.includes("flux")) primaryType = "image";
    else if (set.has("video") || lowerName.includes("sora") || lowerName.includes("veo") || lowerName.includes("kling")) primaryType = "video";
    else if (set.has("audio") || lowerName.includes("whisper") || lowerName.includes("tts")) primaryType = "audio";
    else primaryType = "text";
  }

  const supportsVision =
    set.has("vision") ||
    lowerName.includes("vision") ||
    lowerName.includes("vl") ||
    lowerName.includes("gemini") ||
    lowerName.includes("gpt-5") ||
    lowerName.includes("claude-");

  return { primaryType, supportsVision };
}

export function composeModelCapabilities(
  primaryType: ModelType,
  supportsVision: boolean = false,
  supportsReasoning: boolean = false
): string[] {
  if (primaryType === "embedding") return ["embedding"];
  if (primaryType === "rerank") return ["rerank"];
  if (primaryType === "image") return ["image"];
  if (primaryType === "video") return ["video"];
  if (primaryType === "audio") return ["audio"];
  const caps = primaryType === "decision" ? ["text", "decision"] : ["text"];
  if (supportsVision) caps.push("vision");
  caps.push("tools", "structured");
  if (supportsReasoning) caps.push("reasoning");
  return caps;
}
