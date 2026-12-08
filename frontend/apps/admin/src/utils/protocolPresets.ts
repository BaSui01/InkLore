/**
 * @inklore/admin-console - Single-standard provider & channel protocol registry.
 * Strictly converged to:
 * - Provider protocols: openai | anthropic | gemini | typesafe
 * - Channel protocols: openai | responses | anthropic | gemini | interactions | typesafe
 * Zero environment variable reads, zero implicit fallback to "openai", zero silent provider creation.
 */

import {
  createLlmProvider,
  type ChannelProtocol,
  type LlmProvider,
  type ProviderProtocol,
} from "../api/adminApi";

export const STANDARD_PROTOCOL_LABELS: Record<ProviderProtocol, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  typesafe: "TypeSafe",
};

export const PROVIDER_PROTOCOLS: readonly ProviderProtocol[] = [
  "openai",
  "anthropic",
  "gemini",
  "typesafe",
];

export const CHANNEL_PROTOCOLS: readonly ChannelProtocol[] = [
  "openai",
  "responses",
  "anthropic",
  "gemini",
  "interactions",
  "typesafe",
];

export interface ProtocolOption {
  id: ChannelProtocol;
  labelKey: string;
  providerProtocol: ProviderProtocol;
  providerCode: string;
  isDecisionEndpoint: boolean;
  supportsUpstreamModels: boolean;
  endpointPath: string;
}

export const PROTOCOL_OPTIONS: ProtocolOption[] = [
  {
    id: "openai",
    labelKey: "admin.protocols.openai_chat",
    providerProtocol: "openai",
    providerCode: "openai",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1/chat/completions",
  },
  {
    id: "responses",
    labelKey: "admin.protocols.openai_responses",
    providerProtocol: "openai",
    providerCode: "openai",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1/responses",
  },
  {
    id: "anthropic",
    labelKey: "admin.protocols.anthropic",
    providerProtocol: "anthropic",
    providerCode: "anthropic",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1/messages",
  },
  {
    id: "gemini",
    labelKey: "admin.protocols.gemini",
    providerProtocol: "gemini",
    providerCode: "google",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1beta/models/{model}:generateContent",
  },
  {
    id: "interactions",
    labelKey: "admin.protocols.interactions",
    providerProtocol: "gemini",
    providerCode: "google",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
    endpointPath: "/v1beta/interactions",
  },
  {
    id: "typesafe",
    labelKey: "admin.protocols.typesafe",
    providerProtocol: "typesafe",
    providerCode: "typesafe",
    isDecisionEndpoint: true,
    supportsUpstreamModels: false,
    endpointPath: "/v1/systemone",
  },
];

export function isValidProviderProtocol(protocol?: string | null): protocol is ProviderProtocol {
  if (!protocol) return false;
  return (PROVIDER_PROTOCOLS as readonly string[]).includes(protocol.trim().toLowerCase());
}

export function isValidChannelProtocol(protocol?: string | null): protocol is ChannelProtocol {
  if (!protocol) return false;
  return (CHANNEL_PROTOCOLS as readonly string[]).includes(protocol.trim().toLowerCase());
}

export function normalizeProtocolId(protocol?: string | null): ChannelProtocol | null {
  if (!protocol) return null;
  const normalized = protocol.trim().toLowerCase();
  return isValidChannelProtocol(normalized) ? normalized : null;
}

export function getProtocolOption(protocol?: string | null): ProtocolOption | undefined {
  const norm = normalizeProtocolId(protocol);
  if (!norm) return undefined;
  return PROTOCOL_OPTIONS.find((opt) => opt.id === norm);
}

export function isChannelProtocolCompatibleWithProvider(
  providerProtocol: ProviderProtocol | string | undefined,
  channelProtocol: ChannelProtocol | string | undefined
): boolean {
  const pp = (providerProtocol || "").trim().toLowerCase();
  const cp = (channelProtocol || "").trim().toLowerCase();
  switch (pp) {
    case "openai":
      return cp === "openai" || cp === "responses";
    case "anthropic":
      return cp === "anthropic";
    case "gemini":
      return cp === "gemini" || cp === "interactions";
    case "typesafe":
      return cp === "typesafe";
    default:
      return false;
  }
}

export function providerProtocolForChannel(channelProtocol: ChannelProtocol): ProviderProtocol {
  switch (channelProtocol) {
    case "responses":
    case "openai":
      return "openai";
    case "anthropic":
      return "anthropic";
    case "interactions":
    case "gemini":
      return "gemini";
    case "typesafe":
      return "typesafe";
  }
}

export function findProviderForProtocol(
  providers: LlmProvider[],
  protocol: ProviderProtocol,
  preferredProviderId?: string
): LlmProvider | undefined {
  if (preferredProviderId) {
    const preferred = providers.find(
      (p) => p.id === preferredProviderId && p.protocol === protocol
    );
    if (preferred) return preferred;
  }
  return (
    providers.find(
      (p) =>
        p.enabled &&
        p.protocol === protocol &&
        p.code.trim().toLowerCase() === protocol
    ) ||
    providers.find((p) => p.enabled && p.protocol === protocol) ||
    providers.find((p) => p.protocol === protocol)
  );
}

export async function ensureProviderForProtocol(
  providers: LlmProvider[],
  protocol: ProviderProtocol,
  preferredProviderId?: string
): Promise<LlmProvider> {
  const existing = findProviderForProtocol(providers, protocol, preferredProviderId);
  if (existing) return existing;
  return createLlmProvider({
    code: protocol,
    title: STANDARD_PROTOCOL_LABELS[protocol],
    protocol,
    enabled: true,
  });
}

export function resolveEndpointPreview(protocol: string, rawBaseUrl: string): string {
  const base = rawBaseUrl.trim().replace(/\/+$/, "");
  const opt = getProtocolOption(protocol);
  if (!opt) return base;
  if (!base) {
    return opt.endpointPath;
  }
  switch (opt.id) {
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
      if (base.endsWith("/v1beta") || base.endsWith("/v1")) {
        return `${base}/models/{model}:generateContent`;
      }
      return `${base}/v1beta/models/{model}:generateContent`;
    case "openai":
      if (base.endsWith("/chat/completions")) return base;
      if (base.endsWith("/v1")) return `${base}/chat/completions`;
      return `${base}/v1/chat/completions`;
  }
}

export interface VendorOption {
  code: string;
  name: string;
}

export const PRESET_VENDORS: VendorOption[] = [
  { code: "openai", name: "OpenAI" },
  { code: "anthropic", name: "Anthropic" },
  { code: "google", name: "Google" },
  { code: "deepseek", name: "DeepSeek" },
  { code: "typesafe", name: "TypeSafe" },
  { code: "qwen", name: "Qwen" },
  { code: "cohere", name: "Cohere" },
  { code: "voyage", name: "Voyage" },
  { code: "custom", name: "Custom" },
];
