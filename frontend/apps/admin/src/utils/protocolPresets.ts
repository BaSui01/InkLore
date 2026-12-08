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

const CHANNEL_PROTOCOL_SET: readonly ChannelProtocol[] = [
  "openai",
  "responses",
  "anthropic",
  "gemini",
  "interactions",
  "typesafe",
];

export function isValidProviderProtocol(protocol?: string | null): protocol is ProviderProtocol {
  if (!protocol) return false;
  return (PROVIDER_PROTOCOLS as readonly string[]).includes(protocol.trim().toLowerCase());
}

export function isValidChannelProtocol(protocol?: string | null): protocol is ChannelProtocol {
  if (!protocol) return false;
  return (CHANNEL_PROTOCOL_SET as readonly string[]).includes(protocol.trim().toLowerCase());
}

export function normalizeProtocolId(protocol?: string | null): ChannelProtocol | null {
  if (!protocol) return null;
  const normalized = protocol.trim().toLowerCase();
  return isValidChannelProtocol(normalized) ? normalized : null;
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

export function composeEndpointUrl(rawBaseUrl: string, endpointPath: string): string {
  const base = rawBaseUrl.trim().replace(/\/+$/, "");
  const path = endpointPath.trim();
  if (!base) return path;
  if (!path) return base;
  if (base.endsWith(path)) return base;

  const trimmedPath = path.startsWith("/") ? path : `/${path}`;
  if (trimmedPath.startsWith("/v1beta/") && (base.endsWith("/v1beta") || base.endsWith("/v1"))) {
    return `${base}${trimmedPath.slice("/v1beta".length)}`;
  }
  if (trimmedPath.startsWith("/v1/") && base.endsWith("/v1")) {
    return `${base}${trimmedPath.slice("/v1".length)}`;
  }

  for (const prefix of ["/v1beta", "/v1"]) {
    if (trimmedPath.startsWith(`${prefix}/`)) {
      const tail = trimmedPath.slice(prefix.length);
      if (tail && !tail.includes("{") && base.endsWith(tail)) {
        return base;
      }
    }
  }
  return `${base}${trimmedPath}`;
}

export interface ProtocolOption {
  id: ChannelProtocol;
  labelKey: string;
  providerCode: string;
  endpointPath: string;
  isDecisionEndpoint: boolean;
  supportsUpstreamModels: boolean;
}

const PROTOCOL_OPTIONS: Record<ChannelProtocol, ProtocolOption> = {
  openai: {
    id: "openai",
    labelKey: "admin.protocols.openai_chat",
    providerCode: "openai",
    endpointPath: "/v1/chat/completions",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
  },
  responses: {
    id: "responses",
    labelKey: "admin.protocols.openai_responses",
    providerCode: "openai",
    endpointPath: "/v1/responses",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
  },
  anthropic: {
    id: "anthropic",
    labelKey: "admin.protocols.anthropic",
    providerCode: "anthropic",
    endpointPath: "/v1/messages",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
  },
  gemini: {
    id: "gemini",
    labelKey: "admin.protocols.gemini",
    providerCode: "google",
    endpointPath: "/v1beta/models/{model}:generateContent",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
  },
  interactions: {
    id: "interactions",
    labelKey: "admin.protocols.interactions",
    providerCode: "google",
    endpointPath: "/v1beta/interactions",
    isDecisionEndpoint: false,
    supportsUpstreamModels: true,
  },
  typesafe: {
    id: "typesafe",
    labelKey: "admin.protocols.typesafe",
    providerCode: "typesafe",
    endpointPath: "/v1/systemone",
    isDecisionEndpoint: true,
    supportsUpstreamModels: false,
  },
};

export function getProtocolOption(protocol?: string | null): ProtocolOption | undefined {
  const normalized = normalizeProtocolId(protocol);
  return normalized ? PROTOCOL_OPTIONS[normalized] : undefined;
}

export function resolveEndpointPreview(protocol: ChannelProtocol | string | null | undefined, rawBaseUrl: string): string {
  const opt = getProtocolOption(protocol);
  if (!opt) return rawBaseUrl.trim();
  return composeEndpointUrl(rawBaseUrl, opt.endpointPath);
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
