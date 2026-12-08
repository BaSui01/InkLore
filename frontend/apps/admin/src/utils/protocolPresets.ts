/**
 * @inklore/admin-console - 系统厂商与通信协议预设体系 (Vendor & Protocol Presets)
 * 严格遵循 Zero Hardcoding Contract、No Emoji Policy 与零硬编码色彩规范
 * 核心架构原则：模型归属于厂商 (Provider/Brand)，通信协议归属于渠道 (Channel)
 */

import { LlmProvider, createLlmProvider } from "../api/adminApi";

export interface VendorPreset {
  code: string;
  name: string;
  defaultProtocol: "openai" | "anthropic" | "gemini";
  matchKeywords: string[];
}

export interface DecisionModelPreset {
  upstreamName: string;
  title: string;
}

export interface ProtocolOption {
  id: string;
  labelKey: string;
  defaultUrl: string;
  providerCode: string;
  providerTitle: string;
  providerProtocol: string;
  isDecisionEndpoint: boolean;
  supportsUpstreamModels: boolean;
  endpointPath: string;
  presetModels: DecisionModelPreset[];
}

function envUrl(key: string, fallback: string): string {
  try {
    const val = (import.meta as unknown as { env?: Record<string, string> })?.env?.[key];
    return val?.trim() || fallback;
  } catch {
    return fallback;
  }
}

export const DEFAULT_PROTOCOL_URLS = {
  openai: envUrl("VITE_DEFAULT_OPENAI_BASE_URL", "https://api.openai.com/v1"),
  responses: envUrl("VITE_DEFAULT_OPENAI_BASE_URL", "https://api.openai.com/v1"),
  openai_decisions: envUrl("VITE_DEFAULT_OPENAI_BASE_URL", "https://api.openai.com/v1"),
  openai_image: envUrl("VITE_DEFAULT_OPENAI_BASE_URL", "https://api.openai.com/v1"),
  anthropic: envUrl("VITE_DEFAULT_ANTHROPIC_BASE_URL", "https://api.anthropic.com/v1"),
  gemini: envUrl("VITE_DEFAULT_GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta"),
  interactions: envUrl("VITE_DEFAULT_GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta"),
  gemini_decisions: envUrl("VITE_DEFAULT_GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta"),
  typesafe: "",
} as const;

export const PROTOCOL_OPTIONS: ProtocolOption[] = [
  {
    id: "openai",
    labelKey: "admin.protocols.openai_chat",
    defaultUrl: DEFAULT_PROTOCOL_URLS.openai,
    providerCode: "openai",
    providerTitle: "OpenAI",
    providerProtocol: "openai",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1/chat/completions",
    presetModels: [],
  },
  {
    id: "responses",
    labelKey: "admin.protocols.openai_responses",
    defaultUrl: DEFAULT_PROTOCOL_URLS.responses,
    providerCode: "openai",
    providerTitle: "OpenAI",
    providerProtocol: "responses",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1/responses",
    presetModels: [],
  },
  {
    id: "openai_decisions",
    labelKey: "admin.protocols.openai_decisions",
    defaultUrl: DEFAULT_PROTOCOL_URLS.openai_decisions,
    providerCode: "openai",
    providerTitle: "OpenAI",
    providerProtocol: "openai_decisions",
    isDecisionEndpoint: true,
    supportsUpstreamModels: false,
    endpointPath: "/v1/decisions",
    presetModels: [{ upstreamName: "gpt-6-luna", title: "GPT-6 Luna (Decisions)" }],
  },
  {
    id: "openai_image",
    labelKey: "admin.protocols.openai_image",
    defaultUrl: DEFAULT_PROTOCOL_URLS.openai_image,
    providerCode: "openai",
    providerTitle: "OpenAI",
    providerProtocol: "openai_image",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1/images/generations",
    presetModels: [
      { upstreamName: "gpt-image-1", title: "GPT Image 1" },
      { upstreamName: "dall-e-3", title: "DALL·E 3" },
    ],
  },
  {
    id: "anthropic",
    labelKey: "admin.protocols.anthropic",
    defaultUrl: DEFAULT_PROTOCOL_URLS.anthropic,
    providerCode: "anthropic",
    providerTitle: "Anthropic",
    providerProtocol: "anthropic",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1/messages",
    presetModels: [],
  },
  {
    id: "gemini",
    labelKey: "admin.protocols.gemini",
    defaultUrl: DEFAULT_PROTOCOL_URLS.gemini,
    providerCode: "google",
    providerTitle: "Google",
    providerProtocol: "gemini",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1beta/models/{model}:generateContent",
    presetModels: [],
  },
  {
    id: "interactions",
    labelKey: "admin.protocols.interactions",
    defaultUrl: DEFAULT_PROTOCOL_URLS.interactions,
    providerCode: "google",
    providerTitle: "Google",
    providerProtocol: "interactions",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1beta/interactions",
    presetModels: [],
  },
  {
    id: "gemini_decisions",
    labelKey: "admin.protocols.gemini_decisions",
    defaultUrl: DEFAULT_PROTOCOL_URLS.gemini_decisions,
    providerCode: "google",
    providerTitle: "Google",
    providerProtocol: "gemini_decisions",
    isDecisionEndpoint: true,
    supportsUpstreamModels: false,
    endpointPath: "/v1beta/decisions",
    presetModels: [{ upstreamName: "gemini-decision-1", title: "Gemini Decision 1" }],
  },
  {
    id: "typesafe",
    labelKey: "admin.protocols.typesafe",
    defaultUrl: DEFAULT_PROTOCOL_URLS.typesafe,
    providerCode: "typesafe",
    providerTitle: "TypeSafe",
    providerProtocol: "typesafe",
    isDecisionEndpoint: true,
    supportsUpstreamModels: false,
    endpointPath: "/v1/systemone",
    presetModels: [{ upstreamName: "jev", title: "TypeSafe Jev" }],
  },
];

export function getProtocolOption(protocol?: string): ProtocolOption {
  const norm = normalizeProtocolId(protocol);
  return PROTOCOL_OPTIONS.find((opt) => opt.id === norm) || PROTOCOL_OPTIONS[0];
}

export function normalizeProtocolId(protocol?: string, providerCode?: string): string {
  const p = (protocol || "").trim().toLowerCase();
  const c = (providerCode || "").trim().toLowerCase();
  if (p === "openai_responses" || c === "openai_responses" || c === "responses") {
    return "responses";
  }
  if (p === "gemini_interactions" || c === "gemini_interactions" || c === "interactions") {
    return "interactions";
  }
  if (p === "openai_decisions" || c === "openai_decisions") {
    return "openai_decisions";
  }
  if (p === "openai_image" || p === "openai-images" || p === "images" || c === "openai_image") {
    return "openai_image";
  }
  if (p === "gemini_decisions" || c === "gemini_decisions" || c === "google_decisions_native") {
    return "gemini_decisions";
  }
  if (p === "typesafe" || c === "typesafe") {
    return "typesafe";
  }
  if (PROTOCOL_OPTIONS.some((opt) => opt.id === p)) {
    return p;
  }
  return "openai";
}

export function getDefaultBaseUrl(protocol?: string): string {
  return getProtocolOption(protocol).defaultUrl;
}

export function isKnownDefaultBaseUrl(url: string): boolean {
  const normalized = url.trim().replace(/\/+$/, "");
  if (!normalized) return true;
  return Object.values(DEFAULT_PROTOCOL_URLS)
    .filter(Boolean)
    .includes(normalized);
}

/**
 * 预览后端真实拼装的上游请求端点 URL（与 decision_adapters / protocol_adapters 保持一致）
 */
export function resolveEndpointPreview(protocol: string, rawBaseUrl: string): string {
  const base = rawBaseUrl.trim().replace(/\/+$/, "");
  const opt = getProtocolOption(protocol);
  if (!base) {
    return opt.endpointPath;
  }
  switch (opt.id) {
    case "openai_decisions":
      if (base.endsWith("/decisions")) return base;
      if (base.endsWith("/v1")) return `${base}/decisions`;
      return `${base}/v1/decisions`;
    case "openai_image":
      if (base.endsWith("/images/generations") || base.endsWith("/images/edits")) return base;
      if (base.endsWith("/v1")) return `${base}/images/generations`;
      return `${base}/v1/images/generations`;
    case "gemini_decisions":
      if (base.endsWith("/decisions")) return base;
      if (base.endsWith("/v1beta") || base.endsWith("/v1")) return `${base}/decisions`;
      return `${base}/v1beta/decisions`;
    case "typesafe":
      if (base.endsWith("/systemone")) return base;
      if (base.endsWith("/v1")) return `${base}/systemone`;
      return `${base}/v1/systemone`;
    case "responses":
      if (base.endsWith("/responses")) return base;
      if (base.endsWith("/v1")) return `${base}/responses`;
      return `${base}/v1/responses`;
    case "interactions":
      if (base.endsWith("/interactions")) return base;
      if (base.endsWith("/v1beta") || base.endsWith("/v1")) return `${base}/interactions`;
      return `${base}/v1beta/interactions`;
    case "anthropic":
      if (base.endsWith("/messages")) return base;
      if (base.endsWith("/v1")) return `${base}/messages`;
      return `${base}/v1/messages`;
    case "gemini":
      if (base.endsWith("/v1beta") || base.endsWith("/v1")) return `${base}/models/{model}:generateContent`;
      return `${base}/v1beta/models/{model}:generateContent`;
    default:
      if (base.endsWith("/chat/completions")) return base;
      if (base.endsWith("/v1")) return `${base}/chat/completions`;
      return `${base}/v1/chat/completions`;
  }
}

export const PRESET_VENDORS: VendorPreset[] = [
  {
    code: "google",
    name: "Google",
    defaultProtocol: "gemini",
    matchKeywords: ["gemini", "gemma", "palm"],
  },
  {
    code: "openai",
    name: "OpenAI",
    defaultProtocol: "openai",
    matchKeywords: ["gpt", "o1", "o3", "o4", "dall-e", "text-embedding", "whisper", "sora"],
  },
  {
    code: "anthropic",
    name: "Anthropic",
    defaultProtocol: "anthropic",
    matchKeywords: ["claude"],
  },
  {
    code: "deepseek",
    name: "DeepSeek",
    defaultProtocol: "openai",
    matchKeywords: ["deepseek"],
  },
  {
    code: "typesafe",
    name: "TypeSafe",
    defaultProtocol: "openai",
    matchKeywords: ["jev", "typesafe"],
  },
  {
    code: "qwen",
    name: "Qwen",
    defaultProtocol: "openai",
    matchKeywords: ["qwen", "qwq"],
  },
  {
    code: "custom",
    name: "Custom",
    defaultProtocol: "openai",
    matchKeywords: [],
  },
];

/**
 * 根据模型真实名称智能推导所属厂商代码 (如 gemini -> google, gpt -> openai)
 */
export function inferVendorFromModelName(modelName: string): string {
  const lower = modelName.trim().toLowerCase();
  if (!lower) return "openai";
  for (const v of PRESET_VENDORS) {
    if (v.matchKeywords.some((kw) => lower.includes(kw))) {
      return v.code;
    }
  }
  return "openai";
}

/**
 * 确保指定厂商 (通过 ID 或 Code) 在当前租户数据库中存在 Provider 实例，不存在则静默创建
 */
export async function ensureVendorProvider(
  vendorCodeOrId: string,
  existingProviders: LlmProvider[]
): Promise<LlmProvider> {
  const norm = vendorCodeOrId.trim();
  const byId = existingProviders.find((p) => p.id === norm);
  if (byId) return byId;

  const lower = norm.toLowerCase();
  const byCode = existingProviders.find((p) => p.code.toLowerCase() === lower);
  if (byCode) return byCode;

  const preset = PRESET_VENDORS.find((v) => v.code === lower) || {
    code: lower.replace(/[^a-z0-9_]/g, "_") || "custom",
    name: norm.charAt(0).toUpperCase() + norm.slice(1) || "Custom Provider",
    defaultProtocol: "openai" as const,
    matchKeywords: [],
  };

  const newProvider = await createLlmProvider({
    code: preset.code,
    title: preset.name,
    protocol: preset.defaultProtocol,
    enabled: true,
  });
  return newProvider;
}
