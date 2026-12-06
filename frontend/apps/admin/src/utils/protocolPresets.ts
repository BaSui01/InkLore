/**
 * @inklore/admin-console - 系统厂商与通信协议预设体系 (Vendor & Protocol Presets)
 * 严格遵循 Zero Hardcoding Contract、No Emoji Policy 与零硬编码色彩规范
 * 核心架构原则：模型归属于厂商 (Provider/Brand)，通信协议归属于渠道 (Channel)
 */

import { LlmProvider, createLlmProvider } from "../api/adminApi";

export interface VendorPreset {
  code: string;
  name: string;
  defaultProtocol: "deepseek" | "openai" | "anthropic" | "gemini" | "ollama";
  matchKeywords: string[];
}

export interface ProtocolOption {
  id: string;
  labelKey: string;
  defaultUrl: string;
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
  openai_responses: envUrl("VITE_DEFAULT_OPENAI_BASE_URL", "https://api.openai.com/v1"),
  anthropic: envUrl("VITE_DEFAULT_ANTHROPIC_BASE_URL", "https://api.anthropic.com/v1"),
  gemini: envUrl("VITE_DEFAULT_GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta"),
  gemini_openai: envUrl(
    "VITE_DEFAULT_GEMINI_OPENAI_BASE_URL",
    "https://generativelanguage.googleapis.com/v1beta/openai"
  ),
  ollama: envUrl("VITE_DEFAULT_OLLAMA_BASE_URL", "http://localhost:11434"),
} as const;

export const PROTOCOL_OPTIONS: ProtocolOption[] = [
  { id: "openai", labelKey: "admin.protocols.openai_chat", defaultUrl: DEFAULT_PROTOCOL_URLS.openai },
  {
    id: "openai_responses",
    labelKey: "admin.protocols.openai_responses",
    defaultUrl: DEFAULT_PROTOCOL_URLS.openai_responses,
  },
  { id: "anthropic", labelKey: "admin.protocols.anthropic", defaultUrl: DEFAULT_PROTOCOL_URLS.anthropic },
  { id: "gemini", labelKey: "admin.protocols.gemini", defaultUrl: DEFAULT_PROTOCOL_URLS.gemini },
  { id: "ollama", labelKey: "admin.protocols.ollama", defaultUrl: DEFAULT_PROTOCOL_URLS.ollama },
];

export function getDefaultBaseUrl(protocol?: string): string {
  switch (protocol?.toLowerCase()) {
    case "gemini":
    case "gemini_interactions":
      return DEFAULT_PROTOCOL_URLS.gemini;
    case "gemini_openai":
      return DEFAULT_PROTOCOL_URLS.gemini_openai;
    case "anthropic":
      return DEFAULT_PROTOCOL_URLS.anthropic;
    case "ollama":
      return DEFAULT_PROTOCOL_URLS.ollama;
    default:
      return DEFAULT_PROTOCOL_URLS.openai;
  }
}

export function isKnownDefaultBaseUrl(url: string): boolean {
  const normalized = url.trim().replace(/\/+$/, "");
  return Object.values(DEFAULT_PROTOCOL_URLS).includes(normalized);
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
    defaultProtocol: "deepseek",
    matchKeywords: ["deepseek"],
  },
  {
    code: "ollama",
    name: "Ollama",
    defaultProtocol: "ollama",
    matchKeywords: ["ollama", "llama", "mistral", "qwen"],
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
