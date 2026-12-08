/**
 * @inklore/admin-console - 渠道接入与路由配置模态框 (ChannelModal)
 * 严格遵循单标准架构：仅允许 6 类渠道协议 (openai | responses | anthropic | gemini | interactions | typesafe)，
 * 显式绑定在册 Provider 与 Model，未注册上游模型通过显式批量导入确认表 (POST /v1/llm/models/batch) 原子入库。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  CloudDownload,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  Plus,
  Search,
  Wrench,
  X,
} from "lucide-react";
import { Button, Input, Modal, ModelBrandIcon, isImeComposing, useToast } from "@inklore/ui";
import { safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import {
  ChannelProtocol,
  LlmChannel,
  LlmKey,
  LlmModel,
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
import { ChannelKeysSection } from "./ChannelKeysSection";
import {
  MODEL_TYPE_OPTIONS,
  hasVisionCapability,
  parseExplicitModelType,
} from "../utils/modelCapabilities";
import { useLlmProtocols } from "../hooks/useLlmProtocols";
import {
  ensureProviderForProtocol,
  findProviderForProtocol,
  getProtocolOption,
  normalizeProtocolId,
  providerProtocolForChannel,
  resolveEndpointPreview,
} from "../utils/protocolPresets";

type CreateCredentialMode = "api_key" | "skip";

interface SelectedBinding {
  canonicalName: string;
  protocol: ChannelProtocol;
  title: string;
  vendor: string;
  upstreamAlias: string;
}

const bindingKey = (canonicalName: string, protocol: ChannelProtocol) =>
  `${canonicalName}::${protocol}`;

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
  providers: LlmProvider[];
  models: LlmModel[];
  keys?: LlmKey[];
  onSuccess: () => Promise<void>;
}

export function ChannelModal({
  open,
  onClose,
  editingChannel,
  providers,
  models,
  keys = [],
  onSuccess,
}: ChannelModalProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const {
    channelProtocols,
    getProtocolMeta,
    getCompatibleChannelProtocols,
    formatProtocolLabel,
  } = useLlmProtocols();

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
  const [customModelInput, setCustomModelInput] = useState("");
  const [modelSearchQuery, setModelSearchQuery] = useState("");
  const [modelCapabilityFilter, setModelCapabilityFilter] = useState("all");
  const [selectedTestModel, setSelectedTestModel] = useState("");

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
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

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

  const modelByUpstream = useMemo(() => {
    const map = new Map<string, LlmModel>();
    localModels.forEach((m) => map.set(m.upstream_name, m));
    return map;
  }, [localModels]);

  const channelKeysCount = useMemo(() => {
    if (!editingChannel) return 0;
    return keys.filter((k) => k.channel_id === editingChannel.id && k.enabled).length;
  }, [keys, editingChannel]);

  const currentProtocolOption = useMemo(
    () => getProtocolMeta(formProtocol) || getProtocolOption(formProtocol),
    [formProtocol, getProtocolMeta]
  );

  const resolvedEndpointUrl = useMemo(
    () => resolveEndpointPreview(formProtocol, formBaseUrl),
    [formProtocol, formBaseUrl]
  );

  const serializeBindings = (list: SelectedBinding[]) =>
    JSON.stringify(list.map((b) => [b.canonicalName, b.protocol, b.upstreamAlias]));

  const defaultBindingProtocol = (model: LlmModel | undefined, preferred: ChannelProtocol): ChannelProtocol => {
    const mt = parseExplicitModelType(model?.model_type);
    if (!mt) return preferred;
    const compat = getCompatibleChannelProtocols(mt);
    if (compat.length === 0) return preferred;
    return compat.includes(preferred) ? preferred : compat[0];
  };

  useEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      return;
    }

    const sessionKey = editingChannel ? editingChannel.id : "__create__";
    if (initializedSessionRef.current === sessionKey) {
      return;
    }
    initializedSessionRef.current = sessionKey;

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
        canonicalName: string,
        bindProto: ChannelProtocol,
        title: string,
        vendor: string,
        alias: string
      ) => {
        const key = bindingKey(canonicalName, bindProto);
        if (!canonicalName || seen.has(key)) return;
        seen.add(key);
        nextBindings.push({
          canonicalName,
          protocol: bindProto,
          title: title || canonicalName,
          vendor: vendor || "",
          upstreamAlias: alias !== canonicalName ? alias : "",
        });
      };

      if (editingChannel.models && editingChannel.models.length > 0) {
        editingChannel.models.forEach((b) => {
          const m = models.find((mod) => mod.id === b.model_id);
          const canonical = m?.upstream_name || b.upstream_model || b.model_id;
          const vendor = m?.vendor || providerMap.get(m?.provider_id || "")?.code || "";
          const bindProto = normalizeProtocolId(b.protocol) || proto;
          pushBinding(canonical, bindProto, m?.title || canonical, vendor, b.upstream_model || canonical);
        });
      } else if (editingChannel.model_ids && editingChannel.model_ids.length > 0) {
        editingChannel.model_ids.forEach((mid) => {
          const m = models.find((mod) => mod.id === mid);
          if (m) {
            const vendor = m.vendor || providerMap.get(m.provider_id)?.code || "";
            pushBinding(m.upstream_name, proto, m.title, vendor, m.upstream_name);
          }
        });
      } else if (editingChannel.upstream_model) {
        const m = editingChannel.model_id
          ? models.find((mod) => mod.id === editingChannel.model_id)
          : undefined;
        const canonical = m?.upstream_name || editingChannel.upstream_model;
        pushBinding(
          canonical,
          proto,
          m?.title || canonical,
          m?.vendor || "",
          editingChannel.upstream_model
        );
      }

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
        nextBindings[0] ? bindingKey(nextBindings[0].canonicalName, nextBindings[0].protocol) : ""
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
      if (prev.some((b) => b.canonicalName === model.upstream_name && b.protocol === targetProto)) {
        return prev;
      }
      const next: SelectedBinding = {
        canonicalName: model.upstream_name,
        protocol: targetProto,
        title: model.title,
        vendor: model.vendor || providerMap.get(model.provider_id)?.code || "",
        upstreamAlias: "",
      };
      const updated = [...prev, next];
      if (!selectedTestModel) setSelectedTestModel(bindingKey(model.upstream_name, targetProto));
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

  const handleRemoveBinding = (canonicalName: string, protocol: ChannelProtocol) => {
    setFormError(null);
    setSelectedBindings((prev) =>
      prev.filter((b) => !(b.canonicalName === canonicalName && b.protocol === protocol))
    );
  };

  const handleUpdateBindingProtocol = (
    canonicalName: string,
    prevProto: ChannelProtocol,
    nextProto: ChannelProtocol
  ) => {
    setFormError(null);
    setSelectedBindings((prev) => {
      if (
        prevProto !== nextProto &&
        prev.some((b) => b.canonicalName === canonicalName && b.protocol === nextProto)
      ) {
        return prev;
      }
      return prev.map((b) =>
        b.canonicalName === canonicalName && b.protocol === prevProto
          ? { ...b, protocol: nextProto }
          : b
      );
    });
    if (selectedTestModel === bindingKey(canonicalName, prevProto)) {
      setSelectedTestModel(bindingKey(canonicalName, nextProto));
    }
  };

  const handleUpdateUpstreamAlias = (
    canonicalName: string,
    protocol: ChannelProtocol,
    alias: string
  ) => {
    setSelectedBindings((prev) =>
      prev.map((b) =>
        b.canonicalName === canonicalName && b.protocol === protocol
          ? { ...b, upstreamAlias: alias }
          : b
      )
    );
  };

  const handleToggleRegisteredModel = (m: LlmModel) => {
    if (selectedBindings.some((b) => b.canonicalName === m.upstream_name)) {
      setFormError(null);
      setSelectedBindings((prev) => prev.filter((b) => b.canonicalName !== m.upstream_name));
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
        (b) => bindingKey(b.canonicalName, b.protocol) === selectedTestModel
      ) || selectedBindings[0];
    const probeProtocol = activeBinding?.protocol || formProtocol;
    const probeModel =
      activeBinding?.upstreamAlias.trim() ||
      activeBinding?.canonicalName ||
      "";

    setTesting(true);
    try {
      const res = await testLlmChannel({
        channel_id: editingChannel?.id,
        protocol: probeProtocol,
        base_url: baseUrl,
        api_key: formApiKey.trim() || undefined,
        test_model: probeModel || undefined,
      });

      if (res.ok) {
        setTestResult({
          success: true,
          message: `${t("admin.channels.test_result_ok", String(res.status_code), String(res.latency_ms))} · ${res.endpoint}`,
        });
      } else {
        setTestResult({
          success: false,
          message: `${t("admin.channels.test_result_fail", String(res.status_code), res.message || res.endpoint)}`,
        });
      }
    } catch (err: unknown) {
      setTestResult({
        success: false,
        message: safeErrorText(err, t),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async () => {
    const title = formTitle.trim();
    const baseUrl = formBaseUrl.trim();
    const priority = Math.max(0, Math.min(1000, Number(formPriority) || 0));
    const weight = Math.max(1, Math.min(1000, Number(formWeight) || 50));
    const rpm = Math.max(1, Math.min(100000, Number(formRpm) || 600));
    const concurrency = Math.max(1, Math.min(1000, Number(formConcurrency) || 20));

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
      const model = modelByUpstream.get(binding.canonicalName);
      if (!model) {
        missingModels.push(binding.canonicalName);
        continue;
      }
      channelModels.push({
        model_id: model.id,
        protocol: binding.protocol,
        upstream_model: binding.upstreamAlias.trim() || model.upstream_name,
        priority,
        weight,
        enabled: true,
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

    try {
      const targetProtocol = providerProtocolForChannel(formProtocol);
      const resolvedProvider = await ensureProviderForProtocol(
        providers,
        targetProtocol,
        editingChannel?.provider_id
      );

      let savedChannel: LlmChannel;
      if (editingChannel) {
        savedChannel = await updateLlmChannel(editingChannel.id, {
          expected_revision: editingChannel.revision,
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

        const trimmedApiKey = formApiKey.trim();
        const keyTitle = credentialTitle.trim() || `${title}-key`;
        if (credentialMode === "api_key" && trimmedApiKey) {
          await createLlmKey({
            channel_id: savedChannel.id,
            protocol: formProtocol,
            title: keyTitle,
            api_key: trimmedApiKey,
            weight,
            rpm,
            concurrency,
            enabled: true,
          });
        }
      }

      toast.success(t("common.success"));
      onClose();
      await onSuccess();
    } catch (err: unknown) {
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
            {editingChannel
              ? t("admin.channels.modal_edit_title")
              : t("admin.channels.modal_create_title")}
          </span>
        </span>
      }
      footer={
        <div className="w-full flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            {selectedBindings.length > 0 && (
              <select
                value={selectedTestModel}
                onChange={(e) => setSelectedTestModel(e.target.value)}
                aria-label={t("admin.channels.test_model_label")}
                className="h-8 max-w-[240px] px-2.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[11px] font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
              >
                {selectedBindings.map((b) => {
                  const targetName = b.upstreamAlias.trim() || b.canonicalName;
                  const bKey = bindingKey(b.canonicalName, b.protocol);
                  return (
                    <option key={bKey} value={bKey}>
                      {targetName} ({b.protocol})
                    </option>
                  );
                })}
              </select>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={testing}
              icon={<Wrench className="w-3.5 h-3.5" />}
              onClick={handleTestConfiguration}
              disabled={submitting}
            >
              {testing ? t("admin.channels.testing_channel") : t("admin.channels.test_channel_btn")}
            </Button>
          </div>

          <div className="flex items-center gap-2 justify-end">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onClose}
              disabled={submitting}
            >
              {t("admin.channels.modal_cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              loading={submitting}
              onClick={handleSubmit}
            >
              {!editingChannel && selectedBindings.length > 1
                ? t("admin.channels.submit_batch", String(selectedBindings.length))
                : t("admin.channels.modal_submit")}
            </Button>
          </div>
        </div>
      }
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
          <div
            className={`p-3 rounded-xl font-medium flex items-center justify-between gap-2 ${
              testResult.success
                ? "bg-[var(--status-success)]/10 border border-[var(--status-success)]/30 text-[var(--status-success)]"
                : "bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-[var(--status-danger)]"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {testResult.success ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span className="break-all">{testResult.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setTestResult(null)}
              aria-label={t("common.close")}
              className="hover:opacity-75 cursor-pointer p-0.5 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 模块 1：协议、供应商与网关端点 */}
        <div className="space-y-4 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs">
          <div className="flex items-center justify-between pb-3 border-b border-[var(--border-decorative)]">
            <div className="flex items-center gap-2">
              <ModelBrandIcon
                provider={
                  currentProtocolOption && "providerCode" in currentProtocolOption
                    ? currentProtocolOption.providerCode
                    : undefined
                }
                protocol={formProtocol}
                size={15}
                withTile
                tileClassName="w-6 h-6 rounded-lg"
              />
              <span className="font-semibold text-xs text-[var(--text-primary)]">
                {t("admin.channels.section_gw_config")}
              </span>
            </div>

            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer font-medium select-none">
              <input
                type="checkbox"
                checked={formEnabled}
                onChange={(e) => setFormEnabled(e.target.checked)}
                className="rounded accent-[var(--action-primary)] cursor-pointer h-3.5 w-3.5"
              />
              <span>{t("admin.channels.modal_enabled")}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="font-medium text-xs text-[var(--text-secondary)] block">
                {t("admin.channels.protocol_label")}
              </label>
              <select
                value={formProtocol}
                onChange={(e) => handleProtocolChange(e.target.value)}
                disabled={submitting}
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] focus:ring-1 focus:ring-[var(--action-primary)] transition-all cursor-pointer text-xs font-mono"
              >
                {channelProtocols.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {formatProtocolLabel(opt.id, t)}
                  </option>
                ))}
              </select>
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
              {currentProtocolOption &&
              ("is_decision_endpoint" in currentProtocolOption
                ? currentProtocolOption.is_decision_endpoint
                : currentProtocolOption.isDecisionEndpoint)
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
                currentProtocolOption &&
                ("is_decision_endpoint" in currentProtocolOption
                  ? currentProtocolOption.is_decision_endpoint
                  : currentProtocolOption.isDecisionEndpoint)
                  ? t("admin.channels.endpoint_ph")
                  : t("admin.channels.modal_base_url_ph")
              }
            />
            <p className="text-[11px] font-mono text-[var(--text-muted)] truncate" title={resolvedEndpointUrl}>
              {t("admin.channels.endpoint_preview", `POST ${resolvedEndpointUrl}`)}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
            <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
              <span>{t("admin.channels.modal_priority")}</span>
              <Input
                type="number"
                min="0"
                max="1000"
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
        <div className="space-y-3 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-decorative)]">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/10 flex items-center justify-center text-[var(--action-primary)]">
                <KeyRound className="w-3.5 h-3.5" />
              </div>
              <span className="font-semibold text-xs text-[var(--text-primary)]">
                {t("admin.channels.section_secret")}
              </span>
            </div>

            {editingChannel && (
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

          {editingChannel ? (
            <div className="space-y-4">
              <ChannelKeysSection
                channel={editingChannel}
                keys={keys}
                models={localModels}
                onSaved={onSuccess}
              />

              {editingChannel && (
                <div className="pt-3 border-t border-[var(--border-subtle)] space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)] font-medium">
                      {t("admin.channels.secret_api_key_label")}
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
                    placeholder={t("admin.channels.secret_api_key_ph")}
                    autoComplete="off"
                    className="font-mono"
                  />
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {channelKeysCount > 0
                      ? t("admin.channels.secret_key_hint")
                      : t("admin.channels.no_keys_warn")}
                  </p>
                </div>
              )}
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

              <p className="text-[11px] text-[var(--text-muted)]">
                {credentialMode === "api_key"
                  ? t("admin.channels.secret_api_key_save_hint")
                  : t("admin.channels.secret_security_hint")}
              </p>
            </>
          )}
        </div>

        {/* 模块 3：模型绑定、上游模型拉取与显式批量导入 */}
        <div className="space-y-4 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs">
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

            {(currentProtocolOption &&
              ("supports_upstream_models" in currentProtocolOption
                ? currentProtocolOption.supports_upstream_models
                : currentProtocolOption.supportsUpstreamModels)) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={fetchingUpstream}
                icon={<CloudDownload className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
                onClick={handleFetchUpstreamModels}
              >
                {t("admin.channels.fetch_upstream_models_btn")}
              </Button>
            )}
          </div>

          {(currentProtocolOption &&
            ("is_decision_endpoint" in currentProtocolOption
              ? currentProtocolOption.is_decision_endpoint
              : currentProtocolOption.isDecisionEndpoint)) && (
            <div className="px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)] text-[11px] text-[var(--text-secondary)]">
              {t("admin.channels.decision_endpoint_hint")}
            </div>
          )}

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
                editingChannel?.provider_id
              )?.id || ""
            }
            onImported={handleBatchModelsImported}
            onClose={() => setShowBatchImportTable(false)}
          />

          {/* 已绑定模型及上游模型别名编辑器 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-[var(--text-secondary)] font-medium tabular-nums">
                {t("admin.channels.modal_model")} ({selectedBindings.length}) · {t("admin.channels.upstream_alias_label")}
              </span>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={handleSelectAllRegistered}
                  className="text-[var(--action-primary)] hover:underline cursor-pointer transition-colors"
                >
                  {t("admin.channels.models_select_all")}
                </button>
                <span className="text-[var(--border-decorative)]">|</span>
                <button
                  type="button"
                  onClick={handleClearSelected}
                  className="text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer transition-colors"
                >
                  {t("admin.channels.models_clear_all")}
                </button>
              </div>
            </div>

            <div className="min-h-[48px] max-h-48 overflow-y-auto p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)] space-y-1.5">
              {selectedBindings.length === 0 ? (
                <span className="text-[var(--text-muted)] text-[11px] px-1 py-2 block">
                  {t("admin.channels.models_empty_warning")}
                </span>
              ) : (
                selectedBindings.map((b) => {
                  const regModel = modelByUpstream.get(b.canonicalName);
                  const regModelType = parseExplicitModelType(regModel?.model_type);
                  const compatProtocols = regModelType
                    ? getCompatibleChannelProtocols(regModelType)
                    : channelProtocols.map((opt) => opt.id);
                  const remainingProtos = compatProtocols.filter(
                    (p) => !selectedBindings.some((other) => other.canonicalName === b.canonicalName && other.protocol === p)
                  );
                  return (
                    <div
                      key={bindingKey(b.canonicalName, b.protocol)}
                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-decorative)]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <ModelBrandIcon
                          name={b.canonicalName}
                          provider={b.vendor}
                          protocol={b.protocol}
                          size={14}
                        />
                        <span className="font-mono font-medium text-xs text-[var(--text-primary)] truncate">
                          {b.canonicalName}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 flex-1 sm:flex-initial justify-end flex-wrap">
                        <select
                          value={b.protocol}
                          aria-label={t("admin.channels.binding_protocol")}
                          onChange={(e) => {
                            const next = normalizeProtocolId(e.target.value);
                            if (next) handleUpdateBindingProtocol(b.canonicalName, b.protocol, next);
                          }}
                          className="h-7 px-1.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
                        >
                          {compatProtocols.map((p) => (
                            <option
                              key={p}
                              value={p}
                              disabled={
                                p !== b.protocol &&
                                selectedBindings.some(
                                  (other) => other.canonicalName === b.canonicalName && other.protocol === p
                                )
                              }
                            >
                              {p}
                            </option>
                          ))}
                        </select>
                        {regModel && remainingProtos.length > 0 && (
                          <button
                            type="button"
                            onClick={() => addRegisteredBinding(regModel, remainingProtos[0])}
                            title={t("admin.channels.add_protocol_variant")}
                            className="h-7 px-1.5 rounded-md border border-dashed border-[var(--border-decorative)] text-[10px] text-[var(--action-primary)] hover:bg-[var(--action-primary)]/10 cursor-pointer"
                          >
                            +{remainingProtos[0]}
                          </button>
                        )}
                        <ArrowRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                        <input
                          type="text"
                          value={b.upstreamAlias}
                          onChange={(e) =>
                            handleUpdateUpstreamAlias(b.canonicalName, b.protocol, e.target.value)
                          }
                          placeholder={b.canonicalName}
                          title={t("admin.channels.upstream_alias_hint")}
                          className="h-7 w-36 sm:w-44 px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemoveBinding(b.canonicalName, b.protocol)}
                          aria-label={t("common.delete")}
                          className="p-1 text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 输入模型名（已在册则绑定，未注册则进入显式批量导入表） */}
          <div className="flex items-center gap-2 pt-1">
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
              className="flex-1"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={handleAddCustomModel}
            >
              {t("admin.channels.models_add_btn")}
            </Button>
          </div>

          {/* 全品牌在册模型多选清单 */}
          {localModels.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[var(--border-decorative)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                  {t("admin.models.tab_models")} ({filteredCatalogModels.length})
                </span>
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={modelCapabilityFilter}
                    onChange={(e) => setModelCapabilityFilter(e.target.value)}
                    aria-label={t("admin.models.filter_type")}
                    className="px-2 py-1 text-[11px] rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)] cursor-pointer"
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
                  <div className="relative w-36">
                    <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={modelSearchQuery}
                      onChange={(e) => setModelSearchQuery(e.target.value)}
                      placeholder={t("admin.components.search_ph")}
                      className="w-full pl-7 pr-2 py-1 text-[11px] rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--action-primary)]"
                    />
                  </div>
                </div>
              </div>

              <div className="max-h-36 overflow-y-auto space-y-1 p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-decorative)]">
                {filteredCatalogModels.map((m) => {
                  const isChecked = selectedBindings.some((b) => b.canonicalName === m.upstream_name);
                  const modelType = parseExplicitModelType(m.model_type);
                  const typeOpt = MODEL_TYPE_OPTIONS.find((tp) => tp.id === modelType);
                  const vendorCode = m.vendor || providerMap.get(m.provider_id)?.code;

                  return (
                    <label
                      key={m.id}
                      className="flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer text-xs transition-colors gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleRegisteredModel(m)}
                          className="rounded accent-[var(--action-primary)] cursor-pointer h-3.5 w-3.5 shrink-0"
                        />
                        <ModelBrandIcon
                          name={m.upstream_name}
                          provider={vendorCode}
                          size={15}
                        />
                        <span className="font-medium text-[var(--text-primary)] truncate">
                          {m.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                        <span className="font-mono text-[10px] text-[var(--text-muted)] mr-1">
                          {m.upstream_name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--action-primary)]/10 text-[var(--action-primary)]">
                          {typeOpt ? t(typeOpt.labelKey) : m.model_type}
                        </span>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
