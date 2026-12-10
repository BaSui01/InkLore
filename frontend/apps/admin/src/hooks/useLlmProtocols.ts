/**
 * @inklore/admin-console - 从后端 GET /v1/llm/protocols 动态拉取并缓存服务支持的协议与模型类型元数据。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchLlmProtocols,
  type ChannelProtocol,
  type LlmCatalogMetadata,
  type LlmModelType,
  type ModelTypeMeta,
  type ProtocolMeta,
  type ProviderProtocol,
} from "../api/adminApi";
import { useAdminSession } from "../context/AdminSessionContext";
import { composeEndpointUrl } from "../utils/protocolPresets";

let cachedMetadata: LlmCatalogMetadata | null = null;
let cachedEpoch: number | null = null;
let inflightRequest: Promise<LlmCatalogMetadata> | null = null;

function loadMetadataCached(epoch: number): Promise<LlmCatalogMetadata> {
  if (cachedMetadata && cachedEpoch === epoch) {
    return Promise.resolve(cachedMetadata);
  }
  if (cachedEpoch !== epoch) {
    cachedMetadata = null;
    inflightRequest = null;
    cachedEpoch = epoch;
  }
  if (!inflightRequest) {
    const reqEpoch = epoch;
    inflightRequest = fetchLlmProtocols()
      .then((data) => {
        if (cachedEpoch === reqEpoch) {
          cachedMetadata = data;
        }
        return data;
      })
      .finally(() => {
        if (cachedEpoch === reqEpoch) {
          inflightRequest = null;
        }
      });
  }
  return inflightRequest;
}

export function clearLlmProtocolsCache() {
  cachedMetadata = null;
  cachedEpoch = null;
  inflightRequest = null;
}

export function getProtocolLabelKey(protocol: string): string {
  switch (protocol.trim().toLowerCase()) {
    case "openai":
      return "admin.protocols.openai_chat";
    case "responses":
      return "admin.protocols.openai_responses";
    case "anthropic":
      return "admin.protocols.anthropic";
    case "gemini":
      return "admin.protocols.gemini";
    case "interactions":
      return "admin.protocols.interactions";
    case "typesafe":
      return "admin.protocols.typesafe";
    default:
      return "";
  }
}

export function useLlmProtocols() {
  const { isAuthenticated, snapshot } = useAdminSession();
  const epoch = snapshot.sessionEpoch;
  const [metadata, setMetadata] = useState<LlmCatalogMetadata | null>(() =>
    cachedEpoch === epoch ? cachedMetadata : null
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!isAuthenticated) {
      clearLlmProtocolsCache();
      setMetadata(null);
      setLoading(false);
      return;
    }
    if (cachedMetadata && cachedEpoch === epoch) {
      setMetadata(cachedMetadata);
      setLoading(false);
      return;
    }
    if (cachedEpoch !== epoch) {
      clearLlmProtocolsCache();
      setMetadata(null);
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadMetadataCached(epoch)
      .then((data) => {
        if (!cancelled) {
          setMetadata(data);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, epoch]);

  const channelProtocols = useMemo<ProtocolMeta[]>(
    () => metadata?.channel_protocols ?? [],
    [metadata]
  );

  const providerProtocols = useMemo<ProviderProtocol[]>(
    () => metadata?.provider_protocols ?? [],
    [metadata]
  );

  const modelTypes = useMemo<ModelTypeMeta[]>(
    () => metadata?.model_types ?? [],
    [metadata]
  );

  const getProtocolMeta = useCallback(
    (protocol?: string | null): ProtocolMeta | undefined => {
      if (!protocol) return undefined;
      const norm = protocol.trim().toLowerCase();
      return channelProtocols.find((item) => item.id === norm);
    },
    [channelProtocols]
  );

  const getCompatibleChannelProtocols = useCallback(
    (modelType?: LlmModelType | null): ChannelProtocol[] => {
      if (!modelType) {
        return channelProtocols.map((p) => p.id);
      }
      return channelProtocols
        .filter((p) => p.supported_model_types.includes(modelType))
        .map((p) => p.id);
    },
    [channelProtocols]
  );

  const isServiceTierSupported = useCallback(
    (protocol?: string | null): boolean => {
      const meta = getProtocolMeta(protocol);
      return Boolean(meta?.supports_service_tiers);
    },
    [getProtocolMeta]
  );

  const formatProtocolLabel = useCallback(
    (protocol: string, t: (key: string) => string): string => {
      const key = getProtocolLabelKey(protocol);
      return key ? t(key) : protocol;
    },
    []
  );

  const getEndpointPath = useCallback(
    (protocol?: string | null, modelType?: LlmModelType | null): string => {
      const meta = getProtocolMeta(protocol);
      if (!meta) return "";
      if (modelType && meta.endpoints_by_model_type?.[modelType]) {
        return meta.endpoints_by_model_type[modelType];
      }
      return meta.endpoint_path;
    },
    [getProtocolMeta]
  );

  const resolveChannelEndpoint = useCallback(
    (baseUrl: string, protocol?: string | null, modelType?: LlmModelType | null): string => {
      const endpointPath = getEndpointPath(protocol, modelType);
      return composeEndpointUrl(baseUrl, endpointPath);
    },
    [getEndpointPath]
  );

  const getProviderCode = useCallback(
    (protocol?: string | null): string => {
      const meta = getProtocolMeta(protocol);
      if (!meta) return "";
      return meta.provider_protocol === "gemini" ? "google" : meta.provider_protocol;
    },
    [getProtocolMeta]
  );

  return {
    metadata,
    loading,
    error,
    channelProtocols,
    providerProtocols,
    modelTypes,
    getProtocolMeta,
    getCompatibleChannelProtocols,
    isServiceTierSupported,
    formatProtocolLabel,
    getEndpointPath,
    resolveChannelEndpoint,
    getProviderCode,
  };
}
