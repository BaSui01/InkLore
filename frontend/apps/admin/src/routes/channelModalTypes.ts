import type { ChannelProtocol } from "../api/adminApi";

export type CreateCredentialMode = "api_key" | "skip";

export interface SelectedBinding {
  modelId: string;
  canonicalName: string;
  protocol: ChannelProtocol;
  title: string;
  vendor: string;
  upstreamAlias: string;
  priority: string;
  weight: string;
  enabled: boolean;
}

export const bindingKey = (modelId: string, protocol: ChannelProtocol) =>
  `${modelId}::${protocol}`;

export interface ChannelFormSnapshot {
  protocol: ChannelProtocol;
  title: string;
  baseUrl: string;
  priority: string;
  weight: string;
  rpm: string;
  concurrency: string;
  enabled: boolean;
  credentialMode: CreateCredentialMode;
  credentialTitle: string;
  bindingsKey: string;
}
