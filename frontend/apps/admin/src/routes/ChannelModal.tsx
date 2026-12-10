/**
 * @inklore/admin-console - 渠道接入与路由配置模态框 (ChannelModal)
 * 严格遵循单标准架构：仅允许 6 类渠道协议 (openai | responses | anthropic | gemini | interactions | typesafe)，
 * 显式绑定在册 Provider 与 Model，未注册上游模型通过显式批量导入确认表 (POST /v1/llm/models/batch) 原子入库。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CloudDownload,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Wrench,
  X,
} from "lucide-react";
import { Button, Input, Modal, ModelBrandIcon, isImeComposing, useToast } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import {
  ChannelProtocol,
  ChannelTestResult,
  LlmChannel,
  LlmKey,
  LlmModel,
  LlmPricing,
  LlmProvider,
  UpstreamModelItem,
  createLlmChannel,
  createLlmKey,
  fetchUpstreamModels,
  testLlmChannel,
  updateLlmChannel,
} from "../api/adminApi";
import { UpstreamModelPicker } from "./UpstreamModelPicker";
import { BatchModelImportTable } from "./BatchModelImportTable";
import { ChannelBindingSpecEditor } from "./ChannelBindingSpecEditor";
import { ChannelKeysSection, type ChannelKeysSectionHandle } from "./ChannelKeysSection";
import { ChannelProbeResultCard } from "./ChannelProbeResultCard";
import { IconSelect } from "../components/IconSelect";
import {
  MODEL_TYPE_OPTIONS,
  formatTokenShort,
  hasCapability,
  hasVisionCapability,
  parseExplicitModelType,
  resolveChannelRoutePricing,
} from "../utils/modelCapabilities";
import { useLlmProtocols } from "../hooks/useLlmProtocols";
import {
  ensureProviderForProtocol,
  findProviderForProtocol,
  normalizeProtocolId,
  providerProtocolForChannel,
} from "../utils/protocolPresets";

type CreateCredentialMode = "api_key" | "skip";

interface SelectedBinding {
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

const bindingKey = (modelId: string, protocol: ChannelProtocol) =>
  `${modelId}::${protocol}`;

interface ChannelFormSnapshot {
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

interface ChannelModalProps {
  open: boolean;
  onClose: () => void;
  editingChannel: LlmChannel | null;
  initialTab?: "general" | "keys" | "models";
  providers: LlmProvider[];
  models: LlmModel[];
  keys?: LlmKey[];
  pricings?: LlmPricing[];
  onSuccess: () => Promise<void>;
}

export function ChannelModal({
  open,
  onClose,
  editingChannel,
  initialTab = "general",
  providers,
  models,
  keys = [],
  pricings = [],
  onSuccess,
}: ChannelModalProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const {
    loading: protocolsLoading,
    channelProtocols,
    getProtocolMeta,
    getCompatibleChannelProtocols,
    formatProtocolLabel,
    getEndpointPath,
    resolveChannelEndpoint,
    getProviderCode,
  } = useLlmProtocols();

  const [createdChannelDraft, setCreatedChannelDraft] = useState<LlmChannel | null>(null);
  const activeEditingChannel = editingChannel ?? createdChannelDraft;
  const [keyDraftDirty, setKeyDraftDirty] = useState(false);

  // 本地模型目录镜像（批量导入后立即可用并通知父组件刷新）
  const [localModels, setLocalModels] = useState<LlmModel[]>(models);
  const initializedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    setLocalModels(models);
  }, [models]);

  // 基础字段与协议
  const [formProtocol, setFormProtocol] = useState<ChannelProtocol>("openai");
  const [formTitle, setFormTitle] = useState("");
  const [formBaseUrl, setFormBaseUrl] = useState("");
  const [formPriority, setFormPriority] = useState("0");
  const [formWeight, setFormWeight] = useState("50");
  const [formRpm, setFormRpm] = useState("600");
  const [formConcurrency, setFormConcurrency] = useState("20");
  const [formEnabled, setFormEnabled] = useState(true);

  // 凭据（仅支持数据库 AES-256-GCM 加密入库）
  const [credentialMode, setCredentialMode] = useState<CreateCredentialMode>("api_key");
  const [credentialTitle, setCredentialTitle] = useState("");
  const [formApiKey, setFormApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);

  // 已注册模型多选与单渠道上游别名
  const [selectedBindings, setSelectedBindings] = useState<SelectedBinding[]>([]);
  const [expandedBindingKey, setExpandedBindingKey] = useState<string | null>(null);
  const [customModelInput, setCustomModelInput] = useState("");
  const [modelSearchQuery, setModelSearchQuery] = useState("");
  const [modelCapabilityFilter, setModelCapabilityFilter] = useState("all");
  const [selectedTestModel, setSelectedTestModel] = useState("");
  const [catalogPickerOpen, setCatalogPickerOpen] = useState(false);
  const [editingAliasKey, setEditingAliasKey] = useState<string | null>(null);
  const [editTab, setEditTab] = useState<"general" | "keys" | "models">("general");
  const catalogPickerRef = useRef<HTMLDivElement | null>(null);
  const keySectionRef = useRef<ChannelKeysSectionHandle | null>(null);

  // 上游获取模型（拆分为已注册快捷选择 + 未注册显式批量导入确认表）
  const [fetchingUpstream, setFetchingUpstream] = useState(false);
  const [upstreamModels, setUpstreamModels] = useState<UpstreamModelItem[]>([]);
  const [selectedUpstreamIds, setSelectedUpstreamIds] = useState<string[]>([]);
  const [showUpstreamPanel, setShowUpstreamPanel] = useState(false);
  const [unregisteredUpstreamModels, setUnregisteredUpstreamModels] = useState<UpstreamModelItem[]>([]);
  const [showBatchImportTable, setShowBatchImportTable] = useState(false);
  const [upstreamNotice, setUpstreamNotice] = useState<string | null>(null);

  // 反馈状态
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ChannelTestResult | null>(null);

  const [initialSnapshot, setInitialSnapshot] = useState<ChannelFormSnapshot>({
    protocol: "openai",
    title: "",
    baseUrl: "",
    priority: "0",
    weight: "50",
    rpm: "600",
    concurrency: "20",
    enabled: true,
    credentialMode: "api_key",
    credentialTitle: "",
    bindingsKey: "[]",
  });

  const providerMap = useMemo(() => {
    const map = new Map<string, LlmProvider>();
    providers.forEach((p) => map.set(p.id, p));
    return map;
  }, [providers]);

  const modelById = useMemo(() => {
    const map = new Map<string, LlmModel>();
    localModels.forEach((m) => map.set(m.id, m));
    return map;
  }, [localModels]);

  const modelByUpstream = useMemo(() => {
    const map = new Map<string, LlmModel>();
    localModels.forEach((m) => map.set(m.upstream_name, m));
    return map;
  }, [localModels]);

  const channelKeysCount = useMemo(() => {
    if (!activeEditingChannel) return 0;
    return keys.filter((k) => k.channel_id === activeEditingChannel.id && k.enabled).length;
  }, [keys, activeEditingChannel]);

  const activeChannelProtocols = useMemo<ChannelProtocol[]>(() => {
    const set = new Set<ChannelProtocol>();
    selectedBindings.forEach((b) => {
      if (b.protocol) set.add(b.protocol);
    });
    if (set.size === 0 && formProtocol) {
      set.add(formProtocol);
    }
    return Array.from(set);
  }, [selectedBindings, formProtocol]);

  const countBindingMatchedKeys = (modelId: string, routeProto: ChannelProtocol): number => {
    if (!activeEditingChannel) return 0;
    const protoKeys = keys.filter((k) => {
      if (k.channel_id !== activeEditingChannel.id || !k.enabled || k.health === "invalid") {
        return false;
      }
      const keyProtos = (k.protocols || []).map((p) => normalizeProtocolId(p)).filter(Boolean);
      return keyProtos.includes(routeProto);
    });
    const dedicated = protoKeys.filter((k) => (k.model_ids || []).includes(modelId));
    if (dedicated.length > 0) return dedicated.length;
    return protoKeys.filter((k) => (k.model_ids?.length || 0) === 0).length;
  };

  const currentProtocolOption = useMemo(
    () => getProtocolMeta(formProtocol),
    [formProtocol, getProtocolMeta]
  );

  const resolvedEndpointRoutes = useMemo(() => {
    const routes: Array<{ key: string; protocol: ChannelProtocol; endpointPath: string; url: string }> = [];
    const seen = new Set<string>();
    for (const b of selectedBindings) {
      const m = modelById.get(b.modelId) || modelByUpstream.get(b.canonicalName);
      const mt = parseExplicitModelType(m?.model_type);
      const epPath = getEndpointPath(b.protocol, mt);
      const url = resolveChannelEndpoint(formBaseUrl, b.protocol, mt);
      const key = `${b.protocol}:${epPath}`;
      if (!seen.has(key) && url) {
        seen.add(key);
        routes.push({ key, protocol: b.protocol, endpointPath: epPath, url });
      }
    }
    if (routes.length === 0) {
      const epPath = getEndpointPath(formProtocol);
      const url = resolveChannelEndpoint(formBaseUrl, formProtocol);
      if (url) {
        routes.push({ key: formProtocol, protocol: formProtocol, endpointPath: epPath, url });
      }
    }
    return routes;
  }, [selectedBindings, modelById, modelByUpstream, formBaseUrl, formProtocol, getEndpointPath, resolveChannelEndpoint]);

  const serializeBindings = (list: SelectedBinding[]) =>
    JSON.stringify(
      list.map((b) => [b.modelId, b.protocol, b.upstreamAlias, b.priority, b.weight, b.enabled])
    );

  const defaultBindingProtocol = (model: LlmModel | undefined, preferred: ChannelProtocol): ChannelProtocol => {
    const mt = parseExplicitModelType(model?.model_type);
    if (!mt) return preferred;
    const compat = getCompatibleChannelProtocols(mt);
    if (compat.length === 0) return preferred;
    return compat.includes(preferred) ? preferred : compat[0];
  };

  useEffect(() => {
    if (!catalogPickerOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (catalogPickerRef.current && !catalogPickerRef.current.contains(event.target as Node)) {
        setCatalogPickerOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCatalogPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [catalogPickerOpen]);

  useEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      setCreatedChannelDraft(null);
      setKeyDraftDirty(false);
      setCatalogPickerOpen(false);
      setEditingAliasKey(null);
      setExpandedBindingKey(null);
      setEditTab("general");
      return;
    }

    const sessionKey = editingChannel ? editingChannel.id : "__create__";
    if (initializedSessionRef.current === sessionKey) {
      return;
    }
    initializedSessionRef.current = sessionKey;
    setCreatedChannelDraft(null);
    setKeyDraftDirty(false);
    setEditTab(editingChannel ? initialTab : "general");
    setCatalogPickerOpen(false);
    setEditingAliasKey(null);
    setExpandedBindingKey(null);

    setLocalModels(models);
    setFormError(null);
    setTestResult(null);
    setCustomModelInput("");
    setModelSearchQuery("");
    setModelCapabilityFilter("all");
    setUpstreamNotice(null);
    setShowUpstreamPanel(false);
    setUpstreamModels([]);
    setSelectedUpstreamIds([]);
    setUnregisteredUpstreamModels([]);
    setShowBatchImportTable(false);
    setShowApiKey(false);

    if (editingChannel) {
      const p = providerMap.get(editingChannel.provider_id);
      const proto = normalizeProtocolId(editingChannel.protocol || p?.protocol) || "openai";
      const nextBindings: SelectedBinding[] = [];
      const seen = new Set<string>();

      const pushBinding = (
        modelId: string,
        canonicalName: string,
        bindProto: ChannelProtocol,
        title: string,
        vendor: string,
        alias: string,
        priority: number,
        weight: number,
        enabled: boolean
      ) => {
        const key = bindingKey(modelId, bindProto);
        if (!modelId || seen.has(key)) return;
        seen.add(key);
        nextBindings.push({
          modelId,
          canonicalName,
          protocol: bindProto,
          title: title || canonicalName,
          vendor: vendor || "",
          upstreamAlias: alias !== canonicalName ? alias : "",
          priority: String(Math.max(0, Math.min(100, priority))),
          weight: String(Math.max(1, Math.min(1000, weight))),
          enabled,
        });
      };

      (editingChannel.models || []).forEach((b) => {
        const m = models.find((mod) => mod.id === b.model_id);
        const canonical = m?.upstream_name || b.upstream_model || b.model_id;
        const vendor = m?.vendor || providerMap.get(m?.provider_id || "")?.code || "";
        const bindProto = normalizeProtocolId(b.protocol) || proto;
        pushBinding(
          b.model_id,
          canonical,
          bindProto,
          m?.title || canonical,
          vendor,
          b.upstream_model || canonical,
          b.priority ?? editingChannel.priority ?? 0,
          b.weight ?? editingChannel.weight ?? 50,
          b.enabled
        );
      });

      setFormProtocol(proto);
      setFormTitle(editingChannel.title);
      setFormBaseUrl(editingChannel.base_url);
      setFormPriority(String(editingChannel.priority ?? 0));
      setFormWeight(String(editingChannel.weight ?? 50));
      setFormRpm(String(editingChannel.rpm ?? 600));
      setFormConcurrency(String(editingChannel.concurrency ?? 20));
      setFormEnabled(editingChannel.enabled);
      setFormApiKey("");
      setCredentialMode("skip");
      setCredentialTitle("");
      setSelectedBindings(nextBindings);
      setSelectedTestModel(
        nextBindings[0] ? bindingKey(nextBindings[0].modelId, nextBindings[0].protocol) : ""
      );

      setInitialSnapshot({
        protocol: proto,
        title: editingChannel.title,
        baseUrl: editingChannel.base_url,
        priority: String(editingChannel.priority ?? 0),
        weight: String(editingChannel.weight ?? 50),
        rpm: String(editingChannel.rpm ?? 600),
        concurrency: String(editingChannel.concurrency ?? 20),
        enabled: editingChannel.enabled,
        credentialMode: "skip",
        credentialTitle: "",
        bindingsKey: serializeBindings(nextBindings),
      });
    } else {
      const defaultProto: ChannelProtocol = "openai";

      setFormProtocol(defaultProto);
      setFormTitle("");
      setFormBaseUrl("");
      setFormPriority("0");
      setFormWeight("50");
      setFormRpm("600");
      setFormConcurrency("20");
      setFormEnabled(true);
      setCredentialMode("api_key");
      setCredentialTitle("");
      setFormApiKey("");
      setSelectedBindings([]);
      setSelectedTestModel("");

      setInitialSnapshot({
        protocol: defaultProto,
        title: "",
        baseUrl: "",
        priority: "0",
        weight: "50",
        rpm: "600",
        concurrency: "20",
        enabled: true,
        credentialMode: "api_key",
        credentialTitle: "",
        bindingsKey: "[]",
      });
    }
  }, [open, editingChannel, providers, providerMap, models]);

  const isDirty = useMemo(() => {
    if (!open) return false;
    return (
      keyDraftDirty ||
      formProtocol !== initialSnapshot.protocol ||
      formTitle !== initialSnapshot.title ||
      formBaseUrl !== initialSnapshot.baseUrl ||
      formPriority !== initialSnapshot.priority ||
      formWeight !== initialSnapshot.weight ||
      formRpm !== initialSnapshot.rpm ||
      formConcurrency !== initialSnapshot.concurrency ||
      formEnabled !== initialSnapshot.enabled ||
      credentialMode !== initialSnapshot.credentialMode ||
      credentialTitle !== initialSnapshot.credentialTitle ||
      formApiKey.trim() !== "" ||
      customModelInput.trim() !== "" ||
      serializeBindings(selectedBindings) !== initialSnapshot.bindingsKey
    );
  }, [
    open,
    keyDraftDirty,
    formProtocol,
    formTitle,
    formBaseUrl,
    formPriority,
    formWeight,
    formRpm,
    formConcurrency,
    formEnabled,
    credentialMode,
    credentialTitle,
    formApiKey,
    customModelInput,
    selectedBindings,
    initialSnapshot,
  ]);

  const handleProtocolChange = (nextProtoRaw: string) => {
    const nextProto = normalizeProtocolId(nextProtoRaw);
    if (!nextProto) return;
    setFormProtocol(nextProto);
    setTestResult(null);
    setFormError(null);
    setUpstreamNotice(null);
    setShowUpstreamPanel(false);
    setShowBatchImportTable(false);
  };

  const addRegisteredBinding = (model: LlmModel, explicitProto?: ChannelProtocol) => {
    const targetProto = explicitProto || defaultBindingProtocol(model, formProtocol);
    setSelectedBindings((prev) => {
      if (prev.some((b) => b.modelId === model.id && b.protocol === targetProto)) {
        return prev;
      }
      const next: SelectedBinding = {
        modelId: model.id,
        canonicalName: model.upstream_name,
        protocol: targetProto,
        title: model.title,
        vendor: model.vendor || providerMap.get(model.provider_id)?.code || "",
        upstreamAlias: "",
        priority: String(Math.max(0, Math.min(100, Number(formPriority) || 0))),
        weight: String(Math.max(1, Math.min(1000, Number(formWeight) || 50))),
        enabled: true,
      };
      const updated = [...prev, next];
      if (!selectedTestModel) setSelectedTestModel(bindingKey(model.id, targetProto));
      return updated;
    });
  };

  const handleFetchUpstreamModels = async () => {
    setFormError(null);
    setTestResult(null);
    setUpstreamNotice(null);

    const apiKey = formApiKey.trim();
    const baseUrl = formBaseUrl.trim();

    if (!baseUrl) {
      setFormError(t("admin.channels.err_base_url_required"));
      return;
    }
    if (!apiKey) {
      setFormError(t("admin.channels.fetch_models_need_key"));
      return;
    }

    setFetchingUpstream(true);
    try {
      const result = await fetchUpstreamModels({
        protocol: formProtocol,
        base_url: baseUrl,
        api_key: apiKey,
      });

      if (!result || result.length === 0) {
        setFormError(t("admin.channels.fetch_models_empty"));
        setShowUpstreamPanel(false);
        setShowBatchImportTable(false);
        return;
      }

      const registered: UpstreamModelItem[] = [];
      const unregistered: UpstreamModelItem[] = [];
      for (const item of result) {
        if (modelByUpstream.has(item.id)) {
          registered.push(item);
        } else {
          unregistered.push(item);
        }
      }

      setUpstreamModels(registered);
      setSelectedUpstreamIds(registered.map((m) => m.id));
      setShowUpstreamPanel(registered.length > 0);

      setUnregisteredUpstreamModels(unregistered);
      setShowBatchImportTable(unregistered.length > 0);

      setUpstreamNotice(
        t(
          "admin.channels.fetch_models_partitioned",
          String(result.length),
          String(registered.length),
          String(unregistered.length)
        )
      );
    } catch (err: unknown) {
      setShowUpstreamPanel(false);
      setShowBatchImportTable(false);
      setFormError(safeErrorText(err, t));
    } finally {
      setFetchingUpstream(false);
    }
  };

  const handleImportSelectedUpstream = () => {
    if (selectedUpstreamIds.length === 0) return;
    for (const id of selectedUpstreamIds) {
      const reg = modelByUpstream.get(id);
      if (reg) addRegisteredBinding(reg);
    }
    setShowUpstreamPanel(false);
    setFormError(null);
  };

  const handleBatchModelsImported = (createdModels: LlmModel[]) => {
    if (createdModels.length === 0) return;
    setLocalModels((prev) => {
      const byId = new Map(prev.map((m) => [m.id, m]));
      createdModels.forEach((m) => byId.set(m.id, m));
      return Array.from(byId.values());
    });
    createdModels.forEach((m) => addRegisteredBinding(m));

    const createdNames = new Set(createdModels.map((m) => m.upstream_name));
    setUnregisteredUpstreamModels((prev) => {
      const remaining = prev.filter((item) => !createdNames.has(item.id));
      if (remaining.length === 0) setShowBatchImportTable(false);
      return remaining;
    });

    toast.success(
      t("admin.channels.batch_import_success", String(createdModels.length))
    );
    window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
  };

  const handleAddCustomModel = () => {
    const raw = customModelInput.trim();
    if (!raw) return;

    const parts = raw
      .split(/[,，\s]+/)
      .map((p) => p.trim())
      .filter(Boolean);

    const pendingRegistration: UpstreamModelItem[] = [];
    for (const part of parts) {
      const existing = modelByUpstream.get(part);
      if (existing) {
        addRegisteredBinding(existing);
      } else {
        pendingRegistration.push({ id: part, name: part });
      }
    }

    if (pendingRegistration.length > 0) {
      setUnregisteredUpstreamModels((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const merged = [...prev];
        for (const item of pendingRegistration) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      setShowBatchImportTable(true);
    }

    setCustomModelInput("");
    setTestResult(null);
    setFormError(null);
  };

  const handleRemoveBinding = (modelId: string, protocol: ChannelProtocol) => {
    setFormError(null);
    const rk = bindingKey(modelId, protocol);
    if (expandedBindingKey === rk) setExpandedBindingKey(null);
    setSelectedBindings((prev) =>
      prev.filter((b) => !(b.modelId === modelId && b.protocol === protocol))
    );
  };

  const handleUpdateBindingProtocol = (
    modelId: string,
    prevProto: ChannelProtocol,
    nextProto: ChannelProtocol
  ) => {
    setFormError(null);
    setSelectedBindings((prev) => {
      if (
        prevProto !== nextProto &&
        prev.some((b) => b.modelId === modelId && b.protocol === nextProto)
      ) {
        return prev;
      }
      return prev.map((b) =>
        b.modelId === modelId && b.protocol === prevProto
          ? { ...b, protocol: nextProto }
          : b
      );
    });
    const prevKey = bindingKey(modelId, prevProto);
    const nextKey = bindingKey(modelId, nextProto);
    if (selectedTestModel === prevKey) {
      setSelectedTestModel(nextKey);
    }
    if (editingAliasKey === prevKey) {
      setEditingAliasKey(nextKey);
    }
    if (expandedBindingKey === prevKey) {
      setExpandedBindingKey(nextKey);
    }
  };

  const handleUpdateUpstreamAlias = (
    modelId: string,
    protocol: ChannelProtocol,
    alias: string
  ) => {
    setSelectedBindings((prev) =>
      prev.map((b) =>
        b.modelId === modelId && b.protocol === protocol
          ? { ...b, upstreamAlias: alias }
          : b
      )
    );
  };

  const handleUpdateBindingRoute = (
    modelId: string,
    protocol: ChannelProtocol,
    patch: { priority?: string; weight?: string; enabled?: boolean }
  ) => {
    setSelectedBindings((prev) =>
      prev.map((b) =>
        b.modelId === modelId && b.protocol === protocol
          ? { ...b, ...patch }
          : b
      )
    );
  };

  const handleToggleRegisteredModel = (m: LlmModel) => {
    if (selectedBindings.some((b) => b.modelId === m.id)) {
      setFormError(null);
      setSelectedBindings((prev) => prev.filter((b) => b.modelId !== m.id));
    } else {
      addRegisteredBinding(m);
      setFormError(null);
    }
  };

  const handleSelectAllRegistered = () => {
    filteredCatalogModels.forEach((m) => addRegisteredBinding(m));
    setFormError(null);
  };

  const handleClearSelected = () => {
    setSelectedBindings([]);
    setSelectedTestModel("");
  };

  const handleTestConfiguration = async () => {
    setFormError(null);
    setTestResult(null);
    const title = formTitle.trim();
    const baseUrl = formBaseUrl.trim();

    if (!title) {
      setFormError(t("admin.channels.err_title_required"));
      return;
    }
    if (!baseUrl) {
      setFormError(t("admin.channels.err_base_url_required"));
      return;
    }
    if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
      setFormError(t("admin.channels.test_invalid_url"));
      return;
    }

    const activeBinding =
      selectedBindings.find(
        (b) => bindingKey(b.modelId, b.protocol) === selectedTestModel
      ) || selectedBindings[0];
    const probeProtocol = activeBinding?.protocol || formProtocol;
    const probeModel =
      activeBinding?.upstreamAlias.trim() ||
      activeBinding?.canonicalName ||
      "";

    setTesting(true);
    try {
      const res = await testLlmChannel({
        channel_id: activeEditingChannel?.id,
        protocol: probeProtocol,
        base_url: baseUrl,
        api_key: formApiKey.trim() || undefined,
        test_model: probeModel || undefined,
      });
      setTestResult(res);
    } catch (err: unknown) {
      setTestResult({
        ok: false,
        status_code: 0,
        latency_ms: 0,
        endpoint: baseUrl,
        protocol: probeProtocol,
        model: probeModel || undefined,
        message: safeErrorText(err, t),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async () => {
    if (protocolsLoading && channelProtocols.length === 0) {
      return;
    }
    const title = formTitle.trim();
    const baseUrl = formBaseUrl.trim();
    const priority = Math.max(0, Math.min(100, Math.round(Number(formPriority) || 0)));
    const weight = Math.max(1, Math.min(1000, Math.round(Number(formWeight) || 50)));
    const rpm = Math.max(1, Math.min(100000, Math.round(Number(formRpm) || 600)));
    const concurrency = Math.max(1, Math.min(1000, Math.round(Number(formConcurrency) || 20)));

    if (!title) {
      setFormError(t("admin.channels.err_title_required"));
      return;
    }
    if (!baseUrl) {
      setFormError(t("admin.channels.err_base_url_required"));
      return;
    }
    if (selectedBindings.length === 0) {
      setFormError(t("admin.channels.models_empty_warning"));
      return;
    }

    const missingModels: string[] = [];
    const channelModels: Array<{
      model_id: string;
      protocol: ChannelProtocol;
      upstream_model: string;
      priority: number;
      weight: number;
      enabled: boolean;
    }> = [];

    for (const binding of selectedBindings) {
      const model = modelById.get(binding.modelId) || modelByUpstream.get(binding.canonicalName);
      if (!model) {
        missingModels.push(binding.canonicalName);
        continue;
      }
      const bPriorityRaw = Number(binding.priority);
      const bWeightRaw = Number(binding.weight);
      const bPriority = Number.isFinite(bPriorityRaw)
        ? Math.max(0, Math.min(100, Math.round(bPriorityRaw)))
        : priority;
      const bWeight = Number.isFinite(bWeightRaw)
        ? Math.max(1, Math.min(1000, Math.round(bWeightRaw)))
        : weight;
      channelModels.push({
        model_id: model.id,
        protocol: binding.protocol,
        upstream_model: binding.upstreamAlias.trim() || model.upstream_name,
        priority: bPriority,
        weight: bWeight,
        enabled: binding.enabled,
      });
    }

    if (missingModels.length > 0) {
      setFormError(
        t("admin.channels.err_unregistered_models", missingModels.join(", "))
      );
      return;
    }

    setFormError(null);
    setUpstreamNotice(null);
    setSubmitting(true);

    let channelUpdated = false;
    try {
      const targetProtocol = providerProtocolForChannel(formProtocol);
      const resolvedProvider = await ensureProviderForProtocol(
        providers,
        targetProtocol,
        activeEditingChannel?.provider_id
      );

      let savedChannel: LlmChannel;
      if (activeEditingChannel) {
        if (keySectionRef.current?.hasPendingDraft()) {
          const draftSaved = await keySectionRef.current.saveDraft();
          if (!draftSaved) {
            setEditTab("keys");
            return;
          }
        }

        savedChannel = await updateLlmChannel(activeEditingChannel.id, {
          expected_revision: activeEditingChannel.revision,
          provider_id: resolvedProvider.id,
          protocol: formProtocol,
          title,
          base_url: baseUrl,
          priority,
          weight,
          rpm,
          concurrency,
          enabled: formEnabled,
          models: channelModels,
        });
        channelUpdated = true;
        if (createdChannelDraft) {
          setCreatedChannelDraft(savedChannel);
        }

        const trimmedApiKey = formApiKey.trim();
        if (trimmedApiKey) {
          const keyTitle = credentialTitle.trim() || `${title}-key`;
          const keyProtos = activeChannelProtocols.length > 0 ? activeChannelProtocols : [formProtocol];
          await createLlmKey({
            channel_id: savedChannel.id,
            protocols: keyProtos,
            title: keyTitle,
            api_key: trimmedApiKey,
            weight,
            rpm,
            concurrency,
            enabled: true,
          });
          setFormApiKey("");
          setCredentialTitle("");
        }
      } else {
        savedChannel = await createLlmChannel({
          provider_id: resolvedProvider.id,
          protocol: formProtocol,
          title,
          base_url: baseUrl,
          priority,
          weight,
          rpm,
          concurrency,
          enabled: formEnabled,
          models: channelModels,
        });
        channelUpdated = true;
        setCreatedChannelDraft(savedChannel);

        const trimmedApiKey = formApiKey.trim();
        const keyTitle = credentialTitle.trim() || `${title}-key`;
        if (credentialMode === "api_key" && trimmedApiKey) {
          const keyProtos = activeChannelProtocols.length > 0 ? activeChannelProtocols : [formProtocol];
          await createLlmKey({
            channel_id: savedChannel.id,
            protocols: keyProtos,
            title: keyTitle,
            api_key: trimmedApiKey,
            weight,
            rpm,
            concurrency,
            enabled: true,
          });
          setFormApiKey("");
          setCredentialTitle("");
        }
      }

      toast.success(t("common.success"));
      setCreatedChannelDraft(null);
      window.dispatchEvent(new CustomEvent("inklore:llm_catalog_changed"));
      onClose();
      await onSuccess();
    } catch (err: unknown) {
      if (channelUpdated) {
        await onSuccess().catch(() => undefined);
      }
      setFormError(safeErrorText(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  const filteredCatalogModels = useMemo(() => {
    return localModels.filter((m) => {
      const modelType = parseExplicitModelType(m.model_type);
      const supportsVision = hasVisionCapability(m.capabilities);
      if (modelCapabilityFilter !== "all") {
        if (modelCapabilityFilter === "llm_vision") {
          if (modelType !== "llm" || !supportsVision) return false;
        } else if (modelCapabilityFilter === "llm_no_vision") {
          if (modelType !== "llm" || supportsVision) return false;
        } else if (modelType !== modelCapabilityFilter) {
          return false;
        }
      }
      if (!modelSearchQuery.trim()) return true;
      const q = modelSearchQuery.toLowerCase();
      return (
        m.title.toLowerCase().includes(q) ||
        m.upstream_name.toLowerCase().includes(q) ||
        (m.vendor || "").toLowerCase().includes(q) ||
        (m.tags || []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [localModels, modelSearchQuery, modelCapabilityFilter]);

  const activeProbeBinding = useMemo(
    () =>
      selectedBindings.find(
        (b) => bindingKey(b.modelId, b.protocol) === selectedTestModel
      ) ||
      selectedBindings[0] ||
      null,
    [selectedBindings, selectedTestModel]
  );

  const probeModelOptions = useMemo(
    () =>
      selectedBindings.map((b) => {
        const targetName = b.upstreamAlias.trim() || b.canonicalName;
        return {
          value: bindingKey(b.modelId, b.protocol),
          label: targetName,
          badge: b.protocol,
          icon: (
            <ModelBrandIcon
              name={targetName}
              provider={b.vendor}
              protocol={b.protocol}
              size={14}
            />
          ),
        };
      }),
    [selectedBindings]
  );

  const channelProtocolOptions = useMemo(
    () =>
      channelProtocols.map((opt) => ({
        value: opt.id,
        label: formatProtocolLabel(opt.id, t),
        icon: (
          <ModelBrandIcon
            protocol={opt.id}
            provider={getProviderCode(opt.id) || undefined}
            size={14}
          />
        ),
      })),
    [channelProtocols, formatProtocolLabel, t]
  );

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      maxWidth="4xl"
      dirty={isDirty}
      title={
        <span className="inline-flex items-center gap-2.5">
          <span className="w-7 h-7 rounded-lg bg-[var(--action-primary)]/10 flex items-center justify-center text-[var(--action-primary)] shrink-0">
            <Layers className="w-4 h-4" />
          </span>
          <span>
            {activeEditingChannel
              ? t("admin.channels.modal_edit_title")
              : t("admin.channels.modal_create_title")}
          </span>
        </span>
      }
      footer={({ requestClose }) => (
        <div className="w-full flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            {selectedBindings.length > 0 && activeProbeBinding && (
              <IconSelect
                value={bindingKey(activeProbeBinding.modelId, activeProbeBinding.protocol)}
                options={probeModelOptions}
                onChange={setSelectedTestModel}
                disabled={submitting || testing}
                placement="top"
                size="sm"
                ariaLabel={t("admin.channels.test_model_label")}
                className="max-w-[260px] min-w-[180px]"
              />
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={testing}
              icon={<Wrench className="w-3.5 h-3.5" />}
              onClick={handleTestConfiguration}
              disabled={submitting}
              className="shrink-0 whitespace-nowrap"
            >
              {testing ? t("admin.channels.testing_channel") : t("admin.channels.test_channel_btn")}
            </Button>
          </div>

          <div className="flex items-center gap-2 justify-end">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={requestClose}
              disabled={submitting}
            >
              {t("admin.channels.modal_cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              loading={submitting}
              disabled={protocolsLoading && channelProtocols.length === 0}
              onClick={handleSubmit}
            >
              {!activeEditingChannel && selectedBindings.length > 1
                ? t("admin.channels.submit_batch", String(selectedBindings.length))
                : t("admin.channels.modal_submit")}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-4 text-xs text-[var(--text-primary)]">
        {/* 错误提示 */}
        {formError && (
          <div className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)] font-medium flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
            <button
              type="button"
              onClick={() => setFormError(null)}
              aria-label={t("common.close")}
              className="text-[var(--status-danger)] hover:opacity-75 cursor-pointer p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 上游模型拉取提示 */}
        {upstreamNotice && (
          <div className="p-3 rounded-xl bg-[var(--action-primary)]/10 border border-[var(--action-primary)]/30 text-[var(--action-primary)] font-medium flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{upstreamNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setUpstreamNotice(null)}
              aria-label={t("common.close")}
              className="text-[var(--action-primary)] hover:opacity-75 cursor-pointer p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 后端探测结果 */}
        {testResult && (
          <ChannelProbeResultCard
            result={testResult}
            compact
            onClose={() => setTestResult(null)}
            onRetry={handleTestConfiguration}
            retrying={testing}
            onConfigureKeys={
              activeEditingChannel && testResult.key_source === "none"
                ? () => setEditTab("keys")
                : undefined
            }
          />
        )}

        {/* 编辑模式分段导航：基础与端点 / 密钥管理 / 模型与路由 */}
        {activeEditingChannel && (
          <div
            role="tablist"
            className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={editTab === "general"}
              onClick={() => setEditTab("general")}
              className={`inline-flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                editTab === "general"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs border border-[var(--border-decorative)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0 text-[var(--action-primary)]" />
              <span className="truncate">{t("admin.channels.section_gw_config")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={editTab === "keys"}
              onClick={() => setEditTab("keys")}
              className={`inline-flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                editTab === "keys"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs border border-[var(--border-decorative)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0 text-[var(--action-primary)]" />
              <span className="truncate">{t("admin.channels.section_secret")}</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono bg-[var(--bg-subtle)] text-[var(--text-secondary)] tabular-nums">
                {channelKeysCount}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={editTab === "models"}
              onClick={() => setEditTab("models")}
              className={`inline-flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                editTab === "models"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs border border-[var(--border-decorative)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Cpu className="w-3.5 h-3.5 shrink-0 text-[var(--action-primary)]" />
              <span className="truncate">{t("admin.channels.section_models")}</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono bg-[var(--action-primary)]/12 text-[var(--action-primary)] tabular-nums">
                {selectedBindings.length}
              </span>
            </button>
          </div>
        )}

        {/* 模块 1：协议、供应商与网关端点 */}
        <div
          className={`space-y-4 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs ${
            activeEditingChannel && editTab !== "general" ? "hidden" : ""
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-decorative)] flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <ModelBrandIcon
                provider={getProviderCode(formProtocol) || undefined}
                protocol={formProtocol}
                size={15}
                withTile
                tileClassName="w-6 h-6 rounded-lg"
              />
              <span className="font-semibold text-xs text-[var(--text-primary)]">
                {t("admin.channels.section_gw_config")}
              </span>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--action-primary)]/10 text-[var(--action-primary)] tabular-nums">
                {t("admin.channels.active_protocols_count", String(activeChannelProtocols.length))}
              </span>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={formEnabled}
              disabled={submitting}
              onClick={() => setFormEnabled((prev) => !prev)}
              className={`inline-flex items-center gap-2 h-7 pl-1.5 pr-2.5 rounded-full border text-xs font-medium transition-colors cursor-pointer select-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                formEnabled
                  ? "bg-[var(--status-success)]/12 text-[var(--status-success)] border-[var(--status-success)]/30 hover:bg-[var(--status-success)]/18"
                  : "bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`relative inline-flex items-center w-6 h-3.5 rounded-full transition-colors shrink-0 ${
                  formEnabled ? "bg-[var(--status-success)]" : "bg-[var(--border-control)]"
                }`}
              >
                <span
                  className={`inline-block w-2.5 h-2.5 rounded-full bg-white shadow-xs transition-transform ${
                    formEnabled ? "translate-x-3" : "translate-x-0.5"
                  }`}
                />
              </span>
              <span>{t("admin.channels.modal_enabled")}</span>
            </button>
          </div>

          {activeChannelProtocols.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              {activeChannelProtocols.map((ap) => (
                <span
                  key={ap}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-primary)]"
                >
                  <ModelBrandIcon
                    protocol={ap}
                    provider={getProviderCode(ap) || undefined}
                    size={12}
                  />
                  <span>{formatProtocolLabel(ap, t)}</span>
                </span>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="font-medium text-xs text-[var(--text-secondary)] block">
                {t("admin.channels.default_protocol_label")}
              </label>
              <IconSelect
                value={formProtocol}
                options={channelProtocolOptions}
                onChange={handleProtocolChange}
                disabled={submitting || (protocolsLoading && channelProtocols.length === 0)}
                ariaLabel={t("admin.channels.protocol_label")}
                size="md"
                className="w-full"
              />
            </div>

            <div className="space-y-1.5">
              <label className="font-medium text-xs text-[var(--text-secondary)] block">
                {t("admin.channels.col_title")}
              </label>
              <Input
                value={formTitle}
                onChange={(e) => {
                  setFormTitle(e.target.value);
                  setTestResult(null);
                }}
                placeholder={t("admin.channels.modal_title_ph")}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="font-medium text-xs text-[var(--text-secondary)] block">
              {currentProtocolOption?.is_decision_endpoint
                ? t("admin.channels.endpoint_label")
                : t("admin.channels.modal_base_url")}
            </label>
            <Input
              value={formBaseUrl}
              onChange={(e) => {
                setFormBaseUrl(e.target.value);
                setTestResult(null);
              }}
              placeholder={
                currentProtocolOption?.is_decision_endpoint
                  ? t("admin.channels.endpoint_ph")
                  : t("admin.channels.modal_base_url_ph")
              }
            />
            <div className="space-y-0.5">
              {resolvedEndpointRoutes.map((route) => (
                <p
                  key={route.key}
                  className="text-[11px] font-mono text-[var(--text-muted)] truncate"
                  title={route.url}
                >
                  {t("admin.channels.endpoint_preview", `${route.protocol} · POST ${route.url}`)}
                </p>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
            <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.modal_priority")}</span>
              <Input
                type="number"
                min="0"
                max="100"
                value={formPriority}
                onChange={(e) => setFormPriority(e.target.value)}
                className="font-mono h-8"
              />
            </label>
            <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.modal_weight")}</span>
              <Input
                type="number"
                min="1"
                max="1000"
                value={formWeight}
                onChange={(e) => setFormWeight(e.target.value)}
                className="font-mono h-8"
              />
            </label>
            <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.modal_rpm")}</span>
              <Input
                type="number"
                min="1"
                max="100000"
                value={formRpm}
                onChange={(e) => setFormRpm(e.target.value)}
                className="font-mono h-8"
              />
            </label>
            <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.modal_concurrency")}</span>
              <Input
                type="number"
                min="1"
                max="1000"
                value={formConcurrency}
                onChange={(e) => setFormConcurrency(e.target.value)}
                className="font-mono h-8"
              />
            </label>
          </div>
        </div>

        {/* 模块 2：密钥凭据与探测认证 */}
        <div
          className={`space-y-3 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs ${
            activeEditingChannel && editTab !== "keys" ? "hidden" : ""
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-decorative)]">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/10 flex items-center justify-center text-[var(--action-primary)]">
                <KeyRound className="w-3.5 h-3.5" />
              </div>
              <span className="font-semibold text-xs text-[var(--text-primary)]">
                {t("admin.channels.section_secret")}
              </span>
            </div>

            {activeEditingChannel && (
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  channelKeysCount > 0
                    ? "bg-[var(--status-success)]/12 text-[var(--status-success)]"
                    : "bg-[var(--status-warning)]/12 text-[var(--status-warning)]"
                }`}
              >
                {channelKeysCount > 0
                  ? t("admin.channels.edit_keys_count", String(channelKeysCount))
                  : t("admin.channels.no_keys_short")}
              </span>
            )}
          </div>

          {activeEditingChannel ? (
            <div className="space-y-4">
              <ChannelKeysSection
                ref={keySectionRef}
                channel={activeEditingChannel}
                keys={keys}
                models={localModels}
                liveBoundBindings={selectedBindings}
                onDraftDirtyChange={setKeyDraftDirty}
                onSaved={onSuccess}
              />

              <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5 text-xs">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="space-y-1 text-xs">
                    <span className="text-[var(--text-secondary)] font-medium">
                      {t("admin.channel_keys.name")}
                    </span>
                    <Input
                      value={credentialTitle}
                      onChange={(e) => setCredentialTitle(e.target.value)}
                      placeholder={t("admin.channels.secret_label_ph")}
                    />
                  </label>

                  <div className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)] font-medium">
                        {t("admin.channels.secret_api_key_save_label")}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowApiKey((prev) => !prev)}
                        className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                      >
                        {showApiKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showApiKey ? t("admin.channels.hide_key") : t("admin.channels.show_key")}</span>
                      </button>
                    </div>
                    <Input
                      type={showApiKey ? "text" : "password"}
                      value={formApiKey}
                      onChange={(e) => {
                        setFormApiKey(e.target.value);
                        setTestResult(null);
                        setUpstreamNotice(null);
                      }}
                      placeholder={t("admin.channels.secret_api_key_save_ph")}
                      autoComplete="off"
                      className="font-mono"
                    />
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCredentialMode("api_key")}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    credentialMode === "api_key"
                      ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                      : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  }`}
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span className="truncate">{t("admin.channels.secret_mode_api_key")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCredentialMode("skip")}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    credentialMode === "skip"
                      ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                      : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  }`}
                >
                  <span className="truncate">{t("admin.channels.secret_mode_skip")}</span>
                </button>
              </div>

              {credentialMode === "api_key" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="space-y-1 text-xs">
                    <span className="text-[var(--text-secondary)] font-medium">
                      {t("admin.channel_keys.name")}
                    </span>
                    <Input
                      value={credentialTitle}
                      onChange={(e) => setCredentialTitle(e.target.value)}
                      placeholder={t("admin.channels.secret_label_ph")}
                    />
                  </label>

                  <div className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)] font-medium">
                        {t("admin.channels.secret_api_key_save_label")}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowApiKey((prev) => !prev)}
                        className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                      >
                        {showApiKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showApiKey ? t("admin.channels.hide_key") : t("admin.channels.show_key")}</span>
                      </button>
                    </div>
                    <Input
                      type={showApiKey ? "text" : "password"}
                      value={formApiKey}
                      onChange={(e) => {
                        setFormApiKey(e.target.value);
                        setTestResult(null);
                        setUpstreamNotice(null);
                      }}
                      placeholder={t("admin.channels.secret_api_key_save_ph")}
                      autoComplete="off"
                      className="font-mono"
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* 模块 3：模型绑定、上游模型拉取与显式批量导入 */}
        <div
          className={`space-y-4 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs ${
            activeEditingChannel && editTab !== "models" ? "hidden" : ""
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-[var(--border-decorative)] gap-2">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/10 flex items-center justify-center text-[var(--action-primary)]">
                <Cpu className="w-3.5 h-3.5" />
              </div>
              <span className="font-semibold text-xs text-[var(--text-primary)]">
                {t("admin.channels.section_models")}
              </span>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--action-primary)]/10 text-[var(--action-primary)] tabular-nums">
                {t("admin.channels.models_selected", String(selectedBindings.length))}
              </span>
            </div>

            {currentProtocolOption?.supports_upstream_models && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={fetchingUpstream}
                icon={<CloudDownload className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                onClick={handleFetchUpstreamModels}
                className="shrink-0 whitespace-nowrap"
              >
                {t("admin.channels.fetch_upstream_models_btn")}
              </Button>
            )}
          </div>

          {/* 已在册上游模型快捷绑定面板 */}
          <UpstreamModelPicker
            open={showUpstreamPanel}
            upstreamModels={upstreamModels}
            selectedIds={selectedUpstreamIds}
            onToggleSelect={(id) => {
              if (selectedUpstreamIds.includes(id)) {
                setSelectedUpstreamIds(selectedUpstreamIds.filter((item) => item !== id));
              } else {
                setSelectedUpstreamIds([...selectedUpstreamIds, id]);
              }
            }}
            onSelectAll={() => setSelectedUpstreamIds(upstreamModels.map((m) => m.id))}
            onClearAll={() => setSelectedUpstreamIds([])}
            onImport={handleImportSelectedUpstream}
            onClose={() => setShowUpstreamPanel(false)}
          />

          {/* 未注册上游模型显式批量导入确认表 */}
          <BatchModelImportTable
            open={showBatchImportTable}
            items={unregisteredUpstreamModels}
            providers={providers}
            defaultProtocol={providerProtocolForChannel(formProtocol)}
            defaultProviderId={
              findProviderForProtocol(
                providers,
                providerProtocolForChannel(formProtocol),
                activeEditingChannel?.provider_id
              )?.id || ""
            }
            onImported={handleBatchModelsImported}
            onClose={() => setShowBatchImportTable(false)}
          />

          {/* 合并工具栏：输入模型名 + 弹出式在册模型目录选择器 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-1 min-w-[200px]">
              <Input
                value={customModelInput}
                onChange={(e) => setCustomModelInput(e.target.value)}
                onPressEnter={(e) => {
                  e.preventDefault();
                  handleAddCustomModel();
                }}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddCustomModel();
                  }
                }}
                placeholder={t("admin.channels.models_custom_input_ph")}
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={handleAddCustomModel}
              className="h-9 px-3 shrink-0 whitespace-nowrap"
            >
              {t("admin.channels.models_add_btn")}
            </Button>

            {localModels.length > 0 && (
              <div ref={catalogPickerRef} className="relative">
                <button
                  type="button"
                  onClick={() => setCatalogPickerOpen((prev) => !prev)}
                  aria-expanded={catalogPickerOpen}
                  aria-haspopup="listbox"
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)] transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap"
                >
                  <Search className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                  <span>{t("admin.models.tab_models")}</span>
                  <span className="px-1.5 py-0.2 rounded-full bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-mono text-[10px] tabular-nums">
                    {localModels.length}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-150 ${
                      catalogPickerOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {catalogPickerOpen && (
                  <div
                    role="dialog"
                    aria-label={t("admin.models.tab_models")}
                    className="inklore-glass-popover inklore-sheet-enter absolute right-0 mt-2 w-[340px] sm:w-[400px] max-w-[90vw] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_24px_56px_-12px_rgba(15,22,18,0.28)] p-3 space-y-2.5 z-50"
                  >
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1 min-w-0">
                        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                          type="text"
                          value={modelSearchQuery}
                          onChange={(e) => setModelSearchQuery(e.target.value)}
                          placeholder={t("admin.components.search_ph")}
                          autoFocus
                          className="w-full h-8 pl-8 pr-2.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
                        />
                      </div>
                      <select
                        value={modelCapabilityFilter}
                        onChange={(e) => setModelCapabilityFilter(e.target.value)}
                        aria-label={t("admin.models.filter_type")}
                        className="h-8 px-2 text-[11px] rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer shrink-0"
                      >
                        <option value="all">{t("admin.models.filter_type")}</option>
                        <option value="llm">{t("admin.models.type_text")}</option>
                        <option value="llm_vision">
                          {t("admin.models.type_text")} - {t("admin.models.vision_supported")}
                        </option>
                        <option value="llm_no_vision">
                          {t("admin.models.type_text")} - {t("admin.models.vision_unsupported")}
                        </option>
                        <option value="image">{t("admin.models.type_image")}</option>
                        <option value="embedding">{t("admin.models.type_embedding")}</option>
                        <option value="rerank">{t("admin.models.type_rerank")}</option>
                        <option value="decision">{t("admin.models.type_decision")}</option>
                      </select>
                    </div>

                    <div className="flex items-center justify-between text-[11px] px-0.5">
                      <span className="text-[var(--text-muted)] tabular-nums">
                        {t("admin.models.tab_models")} ({filteredCatalogModels.length})
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleSelectAllRegistered}
                          className="text-[var(--action-primary)] hover:underline cursor-pointer"
                        >
                          {t("admin.channels.models_select_all")}
                        </button>
                        <span className="text-[var(--border-decorative)]">|</span>
                        <button
                          type="button"
                          onClick={handleClearSelected}
                          className="text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          {t("admin.channels.models_clear_all")}
                        </button>
                      </div>
                    </div>

                    <div className="max-h-56 overflow-y-auto space-y-1 pr-0.5">
                      {filteredCatalogModels.length === 0 ? (
                        <div className="py-6 text-center text-[11px] text-[var(--text-muted)]">
                          {t("admin.channels.models_empty_warning")}
                        </div>
                      ) : (
                        filteredCatalogModels.map((m) => {
                          const isChecked = selectedBindings.some(
                            (b) => b.modelId === m.id
                          );
                          const modelType = parseExplicitModelType(m.model_type);
                          const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === modelType);
                          const vendorCode = m.vendor || providerMap.get(m.provider_id)?.code;

                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => handleToggleRegisteredModel(m)}
                              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors cursor-pointer gap-2 ${
                                isChecked
                                  ? "bg-[var(--action-primary)]/10 text-[var(--text-primary)]"
                                  : "hover:bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                                    isChecked
                                      ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)]"
                                      : "border-[var(--border-control)] bg-[var(--bg-paper)]"
                                  }`}
                                >
                                  {isChecked && <Check className="w-3 h-3" strokeWidth={2.5} />}
                                </span>
                                <ModelBrandIcon
                                  name={m.upstream_name}
                                  provider={vendorCode}
                                  size={14}
                                />
                                <div className="min-w-0">
                                  <div className="font-medium truncate leading-tight">{m.title}</div>
                                  <div className="font-mono text-[10px] text-[var(--text-muted)] truncate">
                                    {m.upstream_name}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <span className="px-1.5 py-0.2 rounded text-[9px] font-mono bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                                  {formatTokenShort(m.context_window)}/{formatTokenShort(m.max_output_tokens)}
                                </span>
                                {!m.latest_pricing && (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] font-medium bg-[var(--status-warning)]/12 text-[var(--status-warning)]">
                                    {t("admin.models.pricing_unset")}
                                  </span>
                                )}
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--action-primary)]/10 text-[var(--action-primary)] whitespace-nowrap">
                                  {typeOpt ? t(typeOpt.labelKey) : m.model_type}
                                </span>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 单一已绑定模型路由表（按需内联编辑上游别名） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-[var(--text-secondary)] font-medium tabular-nums">
                {t("admin.channels.modal_model")} ({selectedBindings.length}) · {t("admin.channels.upstream_alias_label")}
              </span>
              {selectedBindings.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearSelected}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer transition-colors"
                >
                  {t("admin.channels.models_clear_all")}
                </button>
              )}
            </div>

            <div className="min-h-[48px] max-h-[340px] overflow-y-auto p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] space-y-2">
              {selectedBindings.length === 0 ? (
                <span className="text-[var(--text-muted)] text-[11px] px-1 py-2 block">
                  {t("admin.channels.models_empty_warning")}
                </span>
              ) : (
                selectedBindings.map((b) => {
                  const bKey = bindingKey(b.modelId, b.protocol);
                  const regModel = modelById.get(b.modelId) || modelByUpstream.get(b.canonicalName);
                  const regModelType = parseExplicitModelType(regModel?.model_type);
                  const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === regModelType);
                  const compatProtocols = regModelType
                    ? getCompatibleChannelProtocols(regModelType)
                    : channelProtocols.map((opt) => opt.id);
                  const remainingProtos = compatProtocols.filter(
                    (p) => !selectedBindings.some((other) => other.modelId === b.modelId && other.protocol === p)
                  );
                  const endpointTitle = resolveChannelEndpoint(formBaseUrl, b.protocol, regModelType);
                  const showAliasInput = editingAliasKey === bKey || b.upstreamAlias.trim() !== "";
                  const routePricing =
                    activeEditingChannel && regModel
                      ? resolveChannelRoutePricing(pricings, regModel.id, activeEditingChannel.id, b.protocol)
                      : null;
                  const effectivePrice = routePricing || regModel?.latest_pricing || null;
                  const isExpanded = expandedBindingKey === bKey;
                  const matchedKeyCount = activeEditingChannel
                    ? countBindingMatchedKeys(b.modelId, b.protocol)
                    : 0;

                  return (
                    <div
                      key={bKey}
                      className="px-2.5 py-2 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-decorative)] space-y-1.5"
                    >
                      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <ModelBrandIcon
                            name={b.canonicalName}
                            provider={b.vendor}
                            protocol={b.protocol}
                            size={15}
                          />
                          <div className="min-w-0 flex items-center gap-1.5">
                            <span
                              className="font-mono font-medium text-xs text-[var(--text-primary)] truncate"
                              title={regModel?.title && regModel.title !== b.canonicalName ? `${regModel.title} (${b.canonicalName})` : b.canonicalName}
                            >
                              {b.canonicalName}
                            </span>
                            {typeOpt && (
                              <span className="hidden md:inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-muted)] whitespace-nowrap shrink-0">
                                {t(typeOpt.labelKey)}
                              </span>
                            )}
                            {!b.enabled && (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-medium bg-[var(--bg-subtle)] text-[var(--text-muted)] border border-[var(--border-decorative)]">
                                {t("admin.components.status_disabled")}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 flex-1 sm:flex-initial justify-end flex-wrap">
                          <div title={endpointTitle}>
                            <IconSelect
                              value={b.protocol}
                              ariaLabel={t("admin.channels.binding_protocol")}
                              size="xs"
                              onChange={(val) => {
                                const next = normalizeProtocolId(val);
                                if (next) handleUpdateBindingProtocol(b.modelId, b.protocol, next);
                              }}
                              options={compatProtocols.map((p) => ({
                                value: p,
                                label: p,
                                icon: <ModelBrandIcon protocol={p} size={12} />,
                                disabled:
                                  p !== b.protocol &&
                                  selectedBindings.some(
                                    (other) =>
                                      other.modelId === b.modelId && other.protocol === p
                                  ),
                              }))}
                              className="min-w-[112px]"
                            />
                          </div>

                          {regModel && remainingProtos.length > 0 && (
                            <button
                              type="button"
                              onClick={() => addRegisteredBinding(regModel, remainingProtos[0])}
                              title={t("admin.channels.add_protocol_variant")}
                              className="h-7 px-2 rounded-md border border-dashed border-[var(--border-decorative)] text-[10px] font-mono text-[var(--action-primary)] hover:bg-[var(--action-primary)]/10 hover:border-[var(--action-primary)]/40 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                            >
                              +{remainingProtos[0]}
                            </button>
                          )}

                          {showAliasInput ? (
                            <input
                              type="text"
                              autoFocus={editingAliasKey === bKey}
                              value={b.upstreamAlias}
                              onChange={(e) =>
                                handleUpdateUpstreamAlias(b.modelId, b.protocol, e.target.value)
                              }
                              onBlur={() => {
                                if (editingAliasKey === bKey && b.upstreamAlias.trim() === "") {
                                  setEditingAliasKey(null);
                                }
                              }}
                              placeholder={b.canonicalName}
                              title={t("admin.channels.upstream_alias_hint")}
                              className="h-7 w-28 sm:w-36 px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-1 focus:ring-[var(--focus-ring)]/25"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => setEditingAliasKey(bKey)}
                              title={t("admin.channels.upstream_alias_hint")}
                              className="h-7 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-decorative)] inline-flex items-center gap-1 cursor-pointer transition-colors shrink-0"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{t("admin.channels.upstream_alias_label")}</span>
                            </button>
                          )}

                          {regModel && (
                            <button
                              type="button"
                              onClick={() => setExpandedBindingKey(isExpanded ? null : bKey)}
                              title={t("admin.channels.binding_specs_title")}
                              className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[10px] font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                                isExpanded
                                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)]"
                                  : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--action-primary)]/40 hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              <span>{t("admin.channels.binding_specs_btn")}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleRemoveBinding(b.modelId, b.protocol)}
                            aria-label={t("common.delete")}
                            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 cursor-pointer shrink-0 transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {regModel && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] pl-5">
                          <span className="px-1.5 py-0.2 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)] font-mono">
                            {formatTokenShort(regModel.context_window)} / {formatTokenShort(regModel.max_output_tokens)}
                          </span>
                          {hasVisionCapability(regModel.capabilities) && (
                            <span className="px-1.5 py-0.2 rounded bg-[var(--status-success)]/12 text-[var(--status-success)] font-medium">
                              {t("admin.models.cap_vision")}
                            </span>
                          )}
                          {regModelType === "llm" && hasCapability(regModel.capabilities, "tools") && (
                            <span className="px-1.5 py-0.2 rounded bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                              {t("admin.models.cap_tools")}
                            </span>
                          )}
                          {regModelType === "llm" && hasCapability(regModel.capabilities, "structured") && (
                            <span className="px-1.5 py-0.2 rounded bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                              {t("admin.models.cap_structured")}
                            </span>
                          )}
                          {regModelType === "llm" && hasCapability(regModel.capabilities, "reasoning") && (
                            <span className="px-1.5 py-0.2 rounded bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                              {t("admin.models.cap_reasoning")}
                            </span>
                          )}
                          {activeEditingChannel && (
                            <button
                              type="button"
                              onClick={() => setEditTab("keys")}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] font-medium cursor-pointer transition-opacity hover:opacity-85 ${
                                matchedKeyCount > 0
                                  ? "bg-[var(--status-success)]/12 text-[var(--status-success)]"
                                  : "bg-[var(--status-warning)]/12 text-[var(--status-warning)]"
                              }`}
                            >
                              <KeyRound className="w-2.5 h-2.5" />
                              <span className="tabular-nums">
                                {matchedKeyCount > 0
                                  ? t("admin.models.channels_matched_keys", String(matchedKeyCount))
                                  : t("admin.models.channels_no_matched_keys")}
                              </span>
                            </button>
                          )}
                          {effectivePrice ? (
                            <span
                              className="px-1.5 py-0.2 rounded font-mono bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-secondary)] max-w-[260px] truncate"
                              title={effectivePrice.expr_source}
                            >
                              {routePricing ? "★ " : ""}
                              {effectivePrice.currency} v{effectivePrice.version} · {effectivePrice.expr_source}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setExpandedBindingKey(bKey)}
                              className="px-1.5 py-0.2 rounded bg-[var(--status-warning)]/12 text-[var(--status-warning)] font-medium hover:underline cursor-pointer"
                            >
                              {t("admin.models.pricing_unset")}
                            </button>
                          )}
                        </div>
                      )}

                      {isExpanded && regModel && (
                        <ChannelBindingSpecEditor
                          model={regModel}
                          channelId={activeEditingChannel?.id}
                          routeProtocol={b.protocol}
                          routePricing={routePricing}
                          priority={b.priority}
                          weight={b.weight}
                          enabled={b.enabled}
                          onChangeRoute={(patch) =>
                            handleUpdateBindingRoute(b.modelId, b.protocol, patch)
                          }
                          onModelUpdated={(updated) => {
                            setLocalModels((prev) =>
                              prev.map((item) => (item.id === updated.id ? updated : item))
                            );
                          }}
                          onPricingSaved={onSuccess}
                        />
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
