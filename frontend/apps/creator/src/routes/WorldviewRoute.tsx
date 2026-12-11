import React, { useState, useEffect, useRef, useMemo, useCallback, type CSSProperties } from "react";
import cytoscape from "cytoscape";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Globe,
  Layers,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Tag,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  AuthenticatedImage,
  Button,
  Badge,
  Drawer,
  Input,
  Textarea,
  Modal,
  ErrorPresenter,
  isImeComposing,
  SegmentedControl,
  SkeletonCard,
  THEME_TOKENS,
  useTheme,
  useToast,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { useWorkspaceSync } from "../context/WorkspaceSyncContext";
import {
  Character,
  CharacterProfile,
  LoreEntry,
  MediaAsset,
  WorldRelation,
  WorldviewGraph,
} from "@inklore/contracts";

export interface WorldviewRouteProps {
  novelId?: string;
  onOpenAgentAssist?: (novelId: string, instruction?: string) => void;
}

type InspectedEntity =
  | { kind: "lore"; item: LoreEntry }
  | { kind: "graphNode"; id: string; label: string; nodeType: string };

interface CharacterDraft {
  name: string;
  aliasesInput: string;
  role_type: "protagonist" | "antagonist" | "supporting" | "cameo";
  status: "active" | "archived";
  life_status: string;
  faction: string;
  abilities: string;
  portrait_file_id: string | null;
  appearance: string;
  description: string;
  personality: string;
  catchphrase: string;
  motivation: string;
  secret: string;
}

interface ConnectedRelationRow {
  key: string;
  relation: WorldRelation | null;
  peerId: string;
  peerName: string;
  peerChar: Character | null;
  predicate: string;
  weight: number | null;
  direction: "outgoing" | "incoming";
}

function readLiveGraphPalette() {
  const defaults = THEME_TOKENS.creator.light;
  if (typeof window === "undefined") {
    return defaults;
  }
  const styles = getComputedStyle(document.documentElement);
  const getVar = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    ...defaults,
    actionPrimary: getVar("--action-primary", defaults.actionPrimary),
    actionOnPrimary: getVar("--action-on-primary", defaults.actionOnPrimary),
    statusWarning: getVar("--status-warning", defaults.statusWarning),
    statusDanger: getVar("--status-danger", defaults.statusDanger),
    statusSuccess: getVar("--status-success", defaults.statusSuccess),
    statusInfo: getVar("--status-info", defaults.statusInfo),
    textPrimary: getVar("--text-primary", defaults.textPrimary),
    textSecondary: getVar("--text-secondary", defaults.textSecondary),
    textMuted: getVar("--text-muted", defaults.textMuted),
    bgSurface: getVar("--bg-surface", defaults.bgSurface),
    bgPaper: getVar("--bg-paper", defaults.bgPaper),
    borderControl: getVar("--border-control", defaults.borderControl),
    borderDecorative: getVar("--border-decorative", defaults.borderDecorative),
  };
}

function roleLabel(role: Character["role_type"], t: (key: string) => string): string {
  switch (role) {
    case "protagonist":
      return t("worldview.role.protagonist");
    case "antagonist":
      return t("worldview.role.antagonist");
    case "cameo":
    case "other":
      return t("worldview.role.cameo");
    case "supporting":
    default:
      return t("worldview.role.supporting");
  }
}

function normalizeUiRoleType(role: string | undefined): CharacterDraft["role_type"] {
  if (role === "protagonist" || role === "antagonist" || role === "supporting") {
    return role;
  }
  if (role === "cameo" || role === "other") {
    return "cameo";
  }
  return "supporting";
}

function toBackendRoleType(role: CharacterDraft["role_type"]): "protagonist" | "antagonist" | "supporting" | "other" {
  return role === "cameo" ? "other" : role;
}

function readProfileString(profile: CharacterProfile | undefined, key: string): string {
  const value = profile?.[key];
  return typeof value === "string" ? value : "";
}

function parseAliases(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input.split(/[,，\n]+/)) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed.slice(0, 60));
    if (out.length >= 20) break;
  }
  return out;
}

function resolveLifeStatusMeta(rawStatus: string, isEn: boolean) {
  const normalized = rawStatus.trim().toLowerCase();
  if (normalized === "deceased" || normalized === "dead") {
    return {
      dotClass: "bg-[var(--status-danger)]",
      label: isEn ? "Deceased" : "已故",
    };
  }
  if (normalized === "unknown" || normalized === "missing") {
    return {
      dotClass: "bg-[var(--text-muted)]",
      label: isEn ? "Unknown" : "未知 / 失踪",
    };
  }
  if (normalized === "revived") {
    return {
      dotClass: "bg-[var(--status-info)]",
      label: isEn ? "Revived" : "复生",
    };
  }
  return {
    dotClass: "bg-[var(--status-success)]",
    label: isEn ? "Alive" : "存活",
  };
}

function buildCharacterDraft(char: Character): CharacterDraft {
  return {
    name: char.name || "",
    aliasesInput: (char.aliases || []).join(", "),
    role_type: normalizeUiRoleType(char.role_type),
    status: char.status === "archived" ? "archived" : "active",
    life_status: readProfileString(char.profile, "life_status") || char.life_status || "alive",
    faction: readProfileString(char.profile, "faction"),
    abilities:
      readProfileString(char.profile, "abilities") ||
      (typeof char.realm_rank === "number" && char.realm_rank > 0 ? String(char.realm_rank) : ""),
    portrait_file_id: char.portrait_file_id || null,
    appearance: readProfileString(char.profile, "appearance"),
    description: char.description ?? char.summary ?? "",
    personality: readProfileString(char.profile, "personality"),
    catchphrase:
      readProfileString(char.profile, "catchphrase") ||
      readProfileString(char.profile, "speech_style"),
    motivation: readProfileString(char.profile, "motivation"),
    secret: readProfileString(char.profile, "secret"),
  };
}

function isSameDraft(a: CharacterDraft, b: CharacterDraft): boolean {
  return (
    a.name === b.name &&
    a.aliasesInput === b.aliasesInput &&
    a.role_type === b.role_type &&
    a.status === b.status &&
    a.life_status === b.life_status &&
    a.faction === b.faction &&
    a.abilities === b.abilities &&
    (a.portrait_file_id || null) === (b.portrait_file_id || null) &&
    a.appearance === b.appearance &&
    a.description === b.description &&
    a.personality === b.personality &&
    a.catchphrase === b.catchphrase &&
    a.motivation === b.motivation &&
    a.secret === b.secret
  );
}

function CharacterAvatar({
  fileId,
  name,
  className = "w-12 h-12 rounded-full",
  textClassName = "text-sm",
}: {
  fileId?: string | null;
  name: string;
  className?: string;
  textClassName?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [fileId]);

  const initial = (name || "?").trim().slice(0, 1) || "?";

  if (fileId && !imgFailed) {
    return (
      <div
        className={`${className} relative overflow-hidden shrink-0 border border-[var(--border-decorative)] bg-[var(--bg-paper)]`}
      >
        <AuthenticatedImage
          src={`/v1/platform/files/${encodeURIComponent(fileId)}/download`}
          alt={name}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${className} shrink-0 border border-[var(--action-primary)]/25 bg-[var(--action-primary)]/12 text-[var(--action-primary)] flex items-center justify-center font-bold select-none ${textClassName}`}
    >
      {initial}
    </div>
  );
}

export function WorldviewRoute({ novelId: initialNovelId, onOpenAgentAssist }: WorldviewRouteProps) {
  const { t, locale } = useTranslation();
  const isEn = locale === "en-US";
  const { mode } = useTheme();
  const toast = useToast();
  const api = getApiSDK();

  const [currentNovelId, setCurrentNovelId] = useState<string | null>(initialNovelId || null);
  const [subView, setSubView] = useState<"roles" | "settings" | "graph">("graph");
  const cyRef = useRef<HTMLDivElement>(null);
  const cyInstance = useRef<cytoscape.Core | null>(null);

  const [characters, setCharacters] = useState<Character[]>([]);
  const [lore, setLore] = useState<LoreEntry[]>([]);
  const [relations, setRelations] = useState<WorldRelation[]>([]);
  const [graphData, setGraphData] = useState<WorldviewGraph | null>(null);
  const [portraitMedia, setPortraitMedia] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  // 创建角色模态框
  const [createCharDrawerOpen, setCreateCharDrawerOpen] = useState(false);
  const [charName, setCharName] = useState("");
  const [charRoleType, setCharRoleType] = useState<"protagonist" | "antagonist" | "supporting" | "cameo">("supporting");
  const [charSummary, setCharSummary] = useState("");
  const [creatingChar, setCreatingChar] = useState(false);
  const [createCharError, setCreateCharError] = useState<unknown>(null);

  // 词条与通用图节点检视模态框
  const [inspectedEntity, setInspectedEntity] = useState<InspectedEntity | null>(null);

  // 右侧立体角色卡抽屉状态
  const [editingChar, setEditingChar] = useState<Character | null>(null);
  const [charDraft, setCharDraft] = useState<CharacterDraft | null>(null);
  const [previousPortraitId, setPreviousPortraitId] = useState<string | null>(null);
  const [savingChar, setSavingChar] = useState(false);
  const [saveCharError, setSaveCharError] = useState<unknown>(null);
  const [generatingPortrait, setGeneratingPortrait] = useState(false);
  const [portraitWarning, setPortraitWarning] = useState<string | null>(null);
  const [portraitError, setPortraitError] = useState<unknown>(null);
  const [relationWeights, setRelationWeights] = useState<Record<string, string>>({});
  const [savingRelationId, setSavingRelationId] = useState<string | null>(null);
  const [pendingPeerSwitch, setPendingPeerSwitch] = useState<Character | null>(null);

  const openCharacterDrawer = useCallback((char: Character) => {
    setEditingChar(char);
    setCharDraft(buildCharacterDraft(char));
    setPreviousPortraitId(char.portrait_file_id || null);
    setSaveCharError(null);
    setPortraitWarning(null);
    setPortraitError(null);
    setPendingPeerSwitch(null);
  }, []);

  const closeCharacterDrawer = useCallback(() => {
    setEditingChar(null);
    setCharDraft(null);
    setPreviousPortraitId(null);
    setSaveCharError(null);
    setPortraitWarning(null);
    setPortraitError(null);
    setPendingPeerSwitch(null);
  }, []);

  const isCharDrawerDirty = useMemo(() => {
    if (!editingChar || !charDraft) return false;
    return !isSameDraft(charDraft, buildCharacterDraft(editingChar));
  }, [editingChar, charDraft]);

  const { versions: syncVersions } = useWorkspaceSync();

  // 1. 初始化 novelId
  useEffect(() => {
    if (initialNovelId) {
      setCurrentNovelId(initialNovelId);
      return;
    }
    let active = true;
    api.content
      .listNovels({ limit: 1 })
      .then((res) => {
        if (!active) return;
        if (res && res.length > 0) {
          setCurrentNovelId(res[0].id);
        }
      })
      .catch((err) => {
        reportSafeDiagnostic("creator.worldview_fetch_novels_failed", err);
      });
    return () => {
      active = false;
    };
  }, [initialNovelId]);

  const refreshPortraitMedia = useCallback(
    async (novelId: string) => {
      try {
        const assets = await api.content.listMedia(novelId, {
          kind: "character_portrait",
          limit: 50,
        });
        setPortraitMedia(assets);
      } catch (err) {
        reportSafeDiagnostic("creator.worldview_fetch_portraits_failed", err);
      }
    },
    [api.content]
  );

  // 2. 加载真实世界观数据
  const loadWorldviewData = useCallback(async () => {
    if (!currentNovelId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [charsRes, loreRes, graphRes, relationsRes, mediaRes] = await Promise.allSettled([
        api.worldview.listCharacters(currentNovelId),
        api.worldview.listLore(currentNovelId),
        api.worldview.getGraph(currentNovelId),
        api.worldview.listRelations(currentNovelId),
        api.content.listMedia(currentNovelId, { kind: "character_portrait", limit: 50 }),
      ]);

      if (charsRes.status === "fulfilled") setCharacters(charsRes.value);
      if (loreRes.status === "fulfilled") setLore(loreRes.value);
      if (graphRes.status === "fulfilled") setGraphData(graphRes.value);
      if (relationsRes.status === "fulfilled") setRelations(relationsRes.value);
      if (mediaRes.status === "fulfilled") setPortraitMedia(mediaRes.value);

      const firstFail = [charsRes, loreRes, graphRes].find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );
      if (firstFail && charsRes.status === "rejected" && loreRes.status === "rejected") {
        setLoadError(firstFail.reason);
      }
    } catch (err) {
      reportSafeDiagnostic("creator.worldview_load_failed", err);
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, [api.content, api.worldview, currentNovelId]);

  useEffect(() => {
    if (currentNovelId) {
      void loadWorldviewData();
    }
  }, [currentNovelId, loadWorldviewData, syncVersions.worldview, syncVersions.media, syncVersions.all]);

  // 同步当前打开抽屉中关系边的权重输入值
  useEffect(() => {
    const next: Record<string, string> = {};
    relations.forEach((rel) => {
      next[rel.id] = String(rel.weight);
    });
    setRelationWeights(next);
  }, [relations]);

  const buildCytoscapeStylesheet = (palette: ReturnType<typeof readLiveGraphPalette>): cytoscape.StylesheetStyle[] => [
    {
      selector: "node",
      style: {
        "background-color": "data(color)",
        "border-width": 2,
        "border-color": palette.bgSurface,
        label: "data(label)",
        color: palette.textPrimary,
        "font-size": "11px",
        "font-weight": 600,
        "text-valign": "bottom",
        "text-halign": "center",
        "text-margin-y": 6,
        "text-background-color": palette.bgSurface,
        "text-background-opacity": 0.88,
        "text-background-padding": "3px",
        "text-background-shape": "roundrectangle",
        width: 40,
        height: 40,
      },
    },
    {
      selector: "node:selected",
      style: {
        "border-width": 3,
        "border-color": palette.actionPrimary,
      },
    },
    {
      selector: "edge",
      style: {
        width: 1.5,
        "line-color": palette.borderControl,
        "target-arrow-color": palette.borderControl,
        "target-arrow-shape": "triangle",
        "curve-style": "bezier",
        label: "data(label)",
        "font-size": "10px",
        color: palette.textSecondary,
        "text-background-opacity": 0.9,
        "text-background-color": palette.bgSurface,
        "text-background-padding": "2px",
      },
    },
  ];

  // 3. 基于真实数据初始化 Cytoscape 图谱
  useEffect(() => {
    if (subView !== "graph" || !cyRef.current) return;

    const palette = readLiveGraphPalette();
    const elementsNodes: cytoscape.NodeDefinition[] = [];
    const elementsEdges: cytoscape.EdgeDefinition[] = [];

    if (graphData && graphData.nodes && graphData.nodes.length > 0) {
      graphData.nodes.forEach((n) => {
        const rawNode = n as unknown as {
          id: string;
          label?: string;
          name?: string;
          type?: string;
          kind?: string;
          color?: string;
        };
        const nodeType = rawNode.type || rawNode.kind || "entity";
        const nodeLabel = rawNode.label || rawNode.name || rawNode.id;
        const fallbackColor =
          nodeType === "character"
            ? palette.actionPrimary
            : nodeType === "lore"
              ? palette.statusSuccess
              : palette.statusWarning;
        elementsNodes.push({
          data: {
            id: rawNode.id,
            label: nodeLabel,
            type: nodeType,
            color: rawNode.color || fallbackColor,
          },
        });
      });
      if (graphData.edges) {
        graphData.edges.forEach((e) => {
          const rawEdge = e as unknown as {
            source?: string;
            target?: string;
            label?: string;
            subject_id?: string;
            object_id?: string;
            predicate?: string;
          };
          const source = rawEdge.source || rawEdge.subject_id || "";
          const target = rawEdge.target || rawEdge.object_id || "";
          const label = rawEdge.label || rawEdge.predicate || "";
          if (source && target) {
            elementsEdges.push({
              data: {
                source,
                target,
                label,
              },
            });
          }
        });
      }
    } else {
      characters.forEach((c) => {
        const color =
          c.role_type === "protagonist"
            ? palette.actionPrimary
            : c.role_type === "antagonist"
              ? palette.statusDanger
              : palette.statusWarning;
        elementsNodes.push({
          data: {
            id: c.id,
            label: `${c.name} (${roleLabel(c.role_type, t)})`,
            type: "character",
            color,
          },
        });
      });
      lore.forEach((l) => {
        elementsNodes.push({
          data: {
            id: l.id,
            label: l.title,
            type: l.category,
            color: palette.statusSuccess,
          },
        });
      });
    }

    if (elementsNodes.length === 0) {
      if (cyInstance.current) {
        cyInstance.current.destroy();
        cyInstance.current = null;
      }
      return;
    }

    const cy = cytoscape({
      container: cyRef.current,
      elements: { nodes: elementsNodes, edges: elementsEdges },
      style: buildCytoscapeStylesheet(palette),
      layout: {
        name: "cose",
        padding: 36,
        animate: false,
      },
    });

    cy.on("tap", "node", (evt) => {
      const nodeId = String(evt.target.id());
      const matchedChar = characters.find((c) => c.id === nodeId);
      if (matchedChar) {
        openCharacterDrawer(matchedChar);
        return;
      }
      const matchedLore = lore.find((l) => l.id === nodeId);
      if (matchedLore) {
        setInspectedEntity({ kind: "lore", item: matchedLore });
        return;
      }
      setInspectedEntity({
        kind: "graphNode",
        id: nodeId,
        label: String(evt.target.data("label") || nodeId),
        nodeType: String(evt.target.data("type") || "entity"),
      });
    });

    cyInstance.current = cy;

    return () => {
      cy.destroy();
      cyInstance.current = null;
    };
  }, [subView, graphData, characters, lore, openCharacterDrawer, t]);

  // 4. 主题切换时实时同步 Cytoscape 配色（通过 rAF 等待 ThemeProvider 写完 CSS 变量）
  useEffect(() => {
    if (subView !== "graph" || !cyInstance.current) return;
    const raf = window.requestAnimationFrame(() => {
      const cy = cyInstance.current;
      if (!cy) return;
      const palette = readLiveGraphPalette();
      cy.nodes().forEach((node) => {
        const nodeId = String(node.id());
        const matchedChar = characters.find((c) => c.id === nodeId);
        if (matchedChar) {
          node.data(
            "color",
            matchedChar.role_type === "protagonist"
              ? palette.actionPrimary
              : matchedChar.role_type === "antagonist"
                ? palette.statusDanger
                : palette.statusWarning
          );
          return;
        }
        const matchedLore = lore.find((l) => l.id === nodeId);
        if (matchedLore) {
          node.data("color", palette.statusSuccess);
          return;
        }
        const graphNode = graphData?.nodes?.find((gn) => gn.id === nodeId);
        if (graphNode && !graphNode.color) {
          node.data(
            "color",
            graphNode.type === "character"
              ? palette.actionPrimary
              : graphNode.type === "lore"
                ? palette.statusSuccess
                : palette.statusWarning
          );
        }
      });
      cy.style().fromJson(buildCytoscapeStylesheet(palette) as unknown as cytoscape.StylesheetJson).update();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [mode, subView, characters, lore, graphData]);

  const handleOpenAiAssist = () => {
    if (onOpenAgentAssist && currentNovelId) {
      onOpenAgentAssist(currentNovelId, t("worldview.aiAssistBtn"));
      return;
    }
    toast.info(t("worldview.aiAssistBtn"), {
      description: t("outline.aiDeduceToastDesc"),
    });
  };

  const closeCreateCharDrawer = () => {
    setCreateCharDrawerOpen(false);
    setCharName("");
    setCharRoleType("supporting");
    setCharSummary("");
    setCreateCharError(null);
  };

  // 创建真实角色
  const handleCreateCharacter = async () => {
    if (!currentNovelId || !charName.trim()) return;
    setCreatingChar(true);
    setCreateCharError(null);
    try {
      const created = await api.worldview.createCharacter(currentNovelId, {
        name: charName.trim(),
        role_type: toBackendRoleType(charRoleType),
        description: charSummary.trim(),
        aliases: [],
      });
      setCharacters((prev) => [...prev, created]);
      toast.success(t("worldview.createdToast"), { description: created.name });
      closeCreateCharDrawer();
      void loadWorldviewData();
    } catch (err) {
      reportSafeDiagnostic("creator.create_character_failed", err);
      setCreateCharError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingChar(false);
    }
  };

  // 保存立体角色卡（CAS expected_revision）
  const saveEditingCharacter = async (): Promise<Character | null> => {
    if (!editingChar || !charDraft) return null;
    const trimmedName = charDraft.name.trim();
    if (!trimmedName) {
      setSaveCharError(new Error(isEn ? "Character name is required" : "请填写角色姓名"));
      return null;
    }

    setSavingChar(true);
    setSaveCharError(null);

    try {
      const nextProfile: CharacterProfile = {
        ...(editingChar.profile || {}),
        life_status: charDraft.life_status.trim() || "alive",
        faction: charDraft.faction.trim(),
        abilities: charDraft.abilities.trim(),
        appearance: charDraft.appearance.trim(),
        personality: charDraft.personality.trim(),
        catchphrase: charDraft.catchphrase.trim(),
        motivation: charDraft.motivation.trim(),
        secret: charDraft.secret.trim(),
      };

      const updated = await api.worldview.updateCharacter(editingChar.id, {
        expected_revision: editingChar.revision,
        name: trimmedName.slice(0, 60),
        description: charDraft.description,
        aliases: parseAliases(charDraft.aliasesInput),
        role_type: toBackendRoleType(charDraft.role_type),
        status: charDraft.status,
        portrait_file_id: charDraft.portrait_file_id || null,
        profile: nextProfile,
      });

      setCharacters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setEditingChar(updated);
      setCharDraft(buildCharacterDraft(updated));
      setPreviousPortraitId(updated.portrait_file_id || null);
      toast.success(t("worldview.profile.saved"), { description: updated.name });
      void loadWorldviewData();
      return updated;
    } catch (err) {
      reportSafeDiagnostic("creator.update_character_failed", err);
      setSaveCharError(err);
      toast.error(safeErrorText(err, t));
      return null;
    } finally {
      setSavingChar(false);
    }
  };

  // AI 生成角色立绘
  const handleGeneratePortrait = async () => {
    if (!editingChar || !charDraft) return;
    setGeneratingPortrait(true);
    setPortraitWarning(null);
    setPortraitError(null);

    try {
      const models = await api.llm.listModels({ limit: 100 });
      const imageModel = models.find((m) => m.model_type === "image" && m.enabled !== false);
      if (!imageModel) {
        setPortraitWarning(t("home.coverNoImageModel"));
        toast.warning(t("home.coverNoImageModel"));
        return;
      }

      const promptParts = [
        `Character portrait: ${charDraft.name.trim() || editingChar.name}`,
        roleLabel(charDraft.role_type, t),
        charDraft.faction.trim() ? `Faction: ${charDraft.faction.trim()}` : "",
        charDraft.abilities.trim() ? `Abilities: ${charDraft.abilities.trim()}` : "",
        charDraft.appearance.trim() ? `Appearance: ${charDraft.appearance.trim()}` : "",
        charDraft.personality.trim() ? `Temperament: ${charDraft.personality.trim()}` : "",
      ].filter(Boolean);

      const res = await api.llm.generateImage({
        model_id: imageModel.id,
        prompt: promptParts.join(". "),
        aspect_ratio: "3:4",
        n: 1,
        task_key: "novel_image",
      });

      const generatedFileId = res.images?.[0]?.file_id;
      if (!generatedFileId) {
        throw new Error(isEn ? "No portrait file returned by image model" : "生图模型未返回有效立绘文件");
      }

      setPreviousPortraitId(charDraft.portrait_file_id || editingChar.portrait_file_id || null);
      setCharDraft((prev) => (prev ? { ...prev, portrait_file_id: generatedFileId } : prev));
      if (currentNovelId) {
        void refreshPortraitMedia(currentNovelId);
      }
    } catch (err) {
      reportSafeDiagnostic("creator.generate_character_portrait_failed", err);
      setPortraitError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setGeneratingPortrait(false);
    }
  };

  // 更新关系权重（CAS expected_revision）
  const handleSaveRelationWeight = async (rel: WorldRelation) => {
    const raw = relationWeights[rel.id];
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, Math.min(100, Math.round(parsed)));
    setSavingRelationId(rel.id);

    try {
      const updated = await api.worldview.updateRelation(rel.id, {
        expected_revision: rel.revision,
        subject_id: rel.subject_id,
        predicate: rel.predicate,
        object_id: rel.object_id,
        description: rel.description || "",
        weight: clamped,
        status: rel.status === "retired" ? "retired" : "active",
      });
      setRelations((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setRelationWeights((prev) => ({ ...prev, [updated.id]: String(updated.weight) }));
      toast.success(t("common.saved"));
    } catch (err) {
      reportSafeDiagnostic("creator.update_relation_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingRelationId(null);
    }
  };

  const handleClickPeerCharacter = (peerChar: Character | null) => {
    if (!peerChar) return;
    if (!isCharDrawerDirty) {
      openCharacterDrawer(peerChar);
      return;
    }
    setPendingPeerSwitch(peerChar);
  };

  const sortedPortraitAssets = useMemo(() => {
    if (!editingChar) return portraitMedia;
    return portraitMedia.toSorted((a, b) => {
      const aMatch = a.entity_id === editingChar.id ? 0 : 1;
      const bMatch = b.entity_id === editingChar.id ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return b.created_at.localeCompare(a.created_at);
    });
  }, [portraitMedia, editingChar]);

  const connectedRelations = useMemo<ConnectedRelationRow[]>(() => {
    if (!editingChar) return [];
    const charById = new Map(characters.map((c) => [c.id, c]));
    const nodeNameById = new Map(
      (graphData?.nodes || []).map((n) => {
        const raw = n as unknown as { id: string; label?: string; name?: string };
        return [raw.id, raw.label || raw.name || raw.id];
      })
    );

    if (relations.length > 0) {
      return relations
        .filter((rel) => rel.subject_id === editingChar.id || rel.object_id === editingChar.id)
        .map((rel) => {
          const outgoing = rel.subject_id === editingChar.id;
          const peerId = outgoing ? rel.object_id : rel.subject_id;
          const peerChar = charById.get(peerId) || null;
          return {
            key: rel.id,
            relation: rel,
            peerId,
            peerName: peerChar?.name || nodeNameById.get(peerId) || peerId,
            peerChar,
            predicate: rel.predicate,
            weight: rel.weight,
            direction: outgoing ? "outgoing" : "incoming",
          };
        });
    }

    if (!graphData?.edges) return [];
    return graphData.edges
      .map((edge, idx): ConnectedRelationRow | null => {
        const raw = edge as unknown as {
          id?: string;
          source?: string;
          target?: string;
          label?: string;
          subject_id?: string;
          object_id?: string;
          predicate?: string;
          weight?: number;
        };
        const source = raw.source || raw.subject_id || "";
        const target = raw.target || raw.object_id || "";
        if (source !== editingChar.id && target !== editingChar.id) return null;
        const outgoing = source === editingChar.id;
        const direction: "outgoing" | "incoming" = outgoing ? "outgoing" : "incoming";
        const peerId = outgoing ? target : source;
        const peerChar = charById.get(peerId) || null;
        return {
          key: raw.id || `${source}-${target}-${idx}`,
          relation: null,
          peerId,
          peerName: peerChar?.name || nodeNameById.get(peerId) || peerId,
          peerChar,
          predicate: raw.label || raw.predicate || t("worldview.inspect.edgeFallback"),
          weight: typeof raw.weight === "number" ? raw.weight : null,
          direction,
        };
      })
      .filter((row): row is ConnectedRelationRow => row !== null);
  }, [editingChar, relations, graphData, characters, t]);

  const hasGraphNodes = (graphData?.nodes?.length ?? 0) > 0 || characters.length > 0 || lore.length > 0;
  const edgeCount = graphData?.edges?.length ?? relations.length;

  const inspectedRelatedEdges = useMemo(() => {
    if (!inspectedEntity || !graphData?.edges) return [];
    const targetId =
      inspectedEntity.kind === "graphNode" ? inspectedEntity.id : inspectedEntity.item.id;
    return graphData.edges.filter((e) => {
      const raw = e as unknown as { source?: string; target?: string; subject_id?: string; object_id?: string };
      const source = raw.source || raw.subject_id;
      const target = raw.target || raw.object_id;
      return source === targetId || target === targetId;
    });
  }, [inspectedEntity, graphData]);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)] p-4 sm:p-6 gap-4">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-decorative)] shrink-0">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            {t("worldview.title")}
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">{t("worldview.subtitle")}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            size="sm"
            ariaLabel={t("worldview.viewSwitchLabel")}
            value={subView}
            onChange={setSubView}
            options={[
              { value: "graph", label: t("worldview.tab.graph") },
              { value: "roles", label: t("worldview.tab.roles", String(characters.length)) },
              { value: "settings", label: t("worldview.tab.settings", String(lore.length)) },
            ]}
          />
          <Button
            size="sm"
            variant="outline"
            icon={<Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
            onClick={handleOpenAiAssist}
          >
            {t("worldview.aiAssistBtn")}
          </Button>
        </div>
      </div>

      {loadError != null && (
        <div className="shrink-0">
          <ErrorPresenter error={loadError} onRetry={() => void loadWorldviewData()} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        {subView === "graph" && (
          <div className="flex-1 min-h-[420px] bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-decorative)] overflow-hidden relative flex flex-col shadow-xs">
            {/* Floating Glass Graph Toolbar */}
            <div className="inklore-glass absolute top-3 inset-x-3 z-10 px-3.5 py-2 rounded-xl border border-[var(--border-decorative)]/80 bg-[var(--bg-surface)]/85 backdrop-blur-md flex flex-wrap items-center justify-between gap-2 shadow-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {t("worldview.graphTitle")}
                </span>
                <Badge variant="outline" size="sm" className="tabular-nums">
                  {t("worldview.graphStats", String(characters.length), String(lore.length))}
                  {edgeCount > 0 ? t("worldview.graphEdges", String(edgeCount)) : ""}
                </Badge>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Maximize2 className="w-3.5 h-3.5" />}
                  onClick={() => cyInstance.current?.fit(undefined, 36)}
                  disabled={!hasGraphNodes}
                >
                  <span className="hidden sm:inline">{t("worldview.fitCanvas")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  icon={<RefreshCw className="w-3.5 h-3.5" />}
                  onClick={() => cyInstance.current?.layout({ name: "cose", padding: 36, animate: true }).run()}
                  disabled={!hasGraphNodes}
                >
                  {t("worldview.relayout")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => setCreateCharDrawerOpen(true)}
                >
                  {t("worldview.addRole")}
                </Button>
              </div>
            </div>

            {/* Cytoscape Canvas / Loading / Empty */}
            {loading && !hasGraphNodes ? (
              <div className="flex-1 p-6 pt-20 grid grid-cols-1 md:grid-cols-2 gap-4 content-start">
                <SkeletonCard lines={3} showAvatar />
                <SkeletonCard lines={3} showAvatar />
              </div>
            ) : !hasGraphNodes ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 sm:p-12 pt-20 text-center text-[var(--text-muted)]">
                <Layers className="w-10 h-10 text-[var(--text-muted)]/50 mb-3" />
                <h4 className="text-sm font-semibold text-[var(--text-primary)] mb-1">
                  {t("worldview.emptyTitle")}
                </h4>
                <p className="text-xs text-[var(--text-muted)] mb-4 max-w-md">
                  {t("worldview.emptyDesc")}
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => setCreateCharDrawerOpen(true)}
                >
                  {t("worldview.emptyCreateBtn")}
                </Button>
              </div>
            ) : (
              <div ref={cyRef} className="flex-1 w-full h-full pt-14 cursor-grab active:cursor-grabbing" />
            )}
          </div>
        )}

        {subView === "roles" && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => setCreateCharDrawerOpen(true)}
              >
                {t("worldview.createRoleBtn")}
              </Button>
            </div>

            {loading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <SkeletonCard key={idx} lines={2} showAvatar />
                ))}
              </div>
            ) : characters.length === 0 ? (
              <div className="p-12 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] rounded-2xl bg-[var(--bg-surface)]">
                {t("worldview.rolesEmpty")}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {characters.map((c, idx) => {
                  const lifeMeta = resolveLifeStatusMeta(
                    readProfileString(c.profile, "life_status") || c.life_status || "alive",
                    isEn
                  );
                  const abilities =
                    readProfileString(c.profile, "abilities") ||
                    (typeof c.realm_rank === "number" && c.realm_rank > 0 ? `Lv.${c.realm_rank}` : "");
                  const faction = readProfileString(c.profile, "faction");
                  const catchphrase =
                    readProfileString(c.profile, "catchphrase") ||
                    readProfileString(c.profile, "speech_style");
                  const bioText = c.description || c.summary || t("worldview.noSummary");

                  return (
                    <button
                      type="button"
                      key={c.id}
                      style={{ "--stagger-index": idx } as CSSProperties}
                      onClick={() => openCharacterDrawer(c)}
                      className="inklore-card inklore-stagger-item text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded-2xl"
                    >
                      <div className="inklore-card-surface p-4 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] flex items-start gap-3.5 transition-all h-full">
                        <CharacterAvatar
                          fileId={c.portrait_file_id}
                          name={c.name}
                          className="w-12 h-16 rounded-xl"
                          textClassName="text-base"
                        />
                        <div className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              title={lifeMeta.label}
                              aria-label={lifeMeta.label}
                              className={`w-2 h-2 rounded-full shrink-0 ${lifeMeta.dotClass}`}
                            />
                            <span className="font-semibold text-sm text-[var(--text-primary)] truncate">
                              {c.name}
                            </span>
                            <Badge
                              variant={
                                c.role_type === "protagonist"
                                  ? "success"
                                  : c.role_type === "antagonist"
                                    ? "danger"
                                    : "secondary"
                              }
                              size="sm"
                            >
                              {roleLabel(c.role_type, t)}
                            </Badge>
                            <span className="text-[10px] text-[var(--text-muted)] font-mono tabular-nums ml-auto">
                              rev.{c.revision}
                            </span>
                          </div>

                          {(abilities || faction) && (
                            <div className="flex items-center gap-2 flex-wrap text-[11px] text-[var(--text-muted)]">
                              {faction && <span className="truncate">{faction}</span>}
                              {faction && abilities && <span aria-hidden="true">/</span>}
                              {abilities && (
                                <span className="truncate text-[var(--action-primary)] font-medium">
                                  {abilities}
                                </span>
                              )}
                            </div>
                          )}

                          <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-2">
                            {bioText}
                          </p>

                          {catchphrase && (
                            <p className="text-[11px] text-[var(--text-muted)] italic border-l-2 border-[var(--action-primary)]/40 pl-2 line-clamp-1">
                              {catchphrase}
                            </p>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {subView === "settings" && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            {loading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <SkeletonCard key={idx} lines={3} />
                ))}
              </div>
            ) : lore.length === 0 ? (
              <div className="p-12 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-decorative)] rounded-2xl bg-[var(--bg-surface)]">
                {t("worldview.loreEmpty")}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {lore.map((l, idx) => (
                  <button
                    type="button"
                    key={l.id}
                    style={{ "--stagger-index": idx } as CSSProperties}
                    onClick={() => setInspectedEntity({ kind: "lore", item: l })}
                    className="inklore-card inklore-stagger-item text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded-2xl"
                  >
                    <div className="inklore-card-surface p-4 rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] space-y-2 transition-all">
                      <div className="flex items-center gap-2 font-semibold text-sm text-[var(--text-primary)]">
                        <Globe className="w-4 h-4 text-[var(--status-success)] shrink-0" />
                        <span className="truncate">{l.title}</span>
                        <Badge variant="outline" size="sm" className="shrink-0">{l.category}</Badge>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-3">
                        {l.content || l.description}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 创建角色模态框 */}
      <Modal
        open={createCharDrawerOpen}
        onClose={closeCreateCharDrawer}
        dirty={charName.trim().length > 0 || charSummary.trim().length > 0}
        maxWidth="lg"
        title={t("worldview.drawer.createTitle")}
        subtitle={t("worldview.drawer.createSubtitle")}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={closeCreateCharDrawer} disabled={creatingChar}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              loading={creatingChar}
              disabled={!charName.trim()}
              onClick={handleCreateCharacter}
            >
              {t("worldview.drawer.confirmCreate")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {createCharError != null && (
            <ErrorPresenter error={createCharError} variant="inline" />
          )}
          <div>
            <label
              htmlFor="worldview-char-name"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
            >
              {t("worldview.drawer.nameLabel")}
            </label>
            <Input
              id="worldview-char-name"
              value={charName}
              onChange={(e) => setCharName(e.target.value)}
              placeholder={t("worldview.drawer.namePh")}
            />
          </div>
          <div>
            <label
              htmlFor="worldview-char-role"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
            >
              {t("worldview.drawer.roleLabel")}
            </label>
            <select
              id="worldview-char-role"
              value={charRoleType}
              onChange={(e) => setCharRoleType(e.target.value as CharacterDraft["role_type"])}
              className="w-full min-h-[40px] text-sm px-3 py-2 rounded-lg border border-[var(--border-control)] bg-[var(--bg-paper)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <option value="protagonist">{t("worldview.role.protagonist")}</option>
              <option value="antagonist">{t("worldview.role.antagonist")}</option>
              <option value="supporting">{t("worldview.role.supporting")}</option>
              <option value="cameo">{t("worldview.role.cameo")}</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="worldview-char-summary"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
            >
              {t("worldview.drawer.summaryLabel")}
            </label>
            <Textarea
              id="worldview-char-summary"
              value={charSummary}
              onChange={(e) => setCharSummary(e.target.value)}
              rows={4}
              placeholder={t("worldview.drawer.summaryPh")}
            />
          </div>
        </div>
      </Modal>

      {/* 右侧立体角色卡编辑抽屉 */}
      <Drawer
        open={editingChar !== null && charDraft !== null}
        onClose={closeCharacterDrawer}
        dirty={isCharDrawerDirty}
        size="lg"
        title={charDraft?.name.trim() || editingChar?.name || t("worldview.inspect.role")}
        subtitle={
          editingChar
            ? `${roleLabel(charDraft?.role_type || editingChar.role_type, t)} · rev.${editingChar.revision}`
            : undefined
        }
        footer={
          <div className="flex items-center justify-between gap-2 w-full">
            <span className="text-[11px] text-[var(--text-muted)]">
              {isCharDrawerDirty
                ? t("editor.statusUnsaved")
                : t("editor.statusSynced")}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={closeCharacterDrawer} disabled={savingChar}>
                {t("common.close")}
              </Button>
              <Button
                variant="primary"
                loading={savingChar}
                disabled={!charDraft?.name.trim()}
                onClick={() => void saveEditingCharacter()}
              >
                {t("worldview.profile.save")}
              </Button>
            </div>
          </div>
        }
      >
        {editingChar && charDraft && (
          <div className="space-y-6">
            {saveCharError != null && (
              <ErrorPresenter error={saveCharError} variant="inline" />
            )}

            {/* 1. 身份档案 */}
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b border-[var(--border-decorative)] pb-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("worldview.profile.groupIdentity")}
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="char-edit-name"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.drawer.nameLabel")}
                  </label>
                  <Input
                    id="char-edit-name"
                    value={charDraft.name}
                    onChange={(e) =>
                      setCharDraft((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                    }
                    placeholder={t("worldview.drawer.namePh")}
                  />
                </div>

                <div>
                  <label
                    htmlFor="char-edit-aliases"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.profile.aliases")}
                  </label>
                  <Input
                    id="char-edit-aliases"
                    value={charDraft.aliasesInput}
                    onChange={(e) =>
                      setCharDraft((prev) =>
                        prev ? { ...prev, aliasesInput: e.target.value } : prev
                      )
                    }
                  />
                </div>

                <div>
                  <label
                    htmlFor="char-edit-role"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.drawer.roleLabel")}
                  </label>
                  <select
                    id="char-edit-role"
                    value={charDraft.role_type}
                    onChange={(e) =>
                      setCharDraft((prev) =>
                        prev
                          ? { ...prev, role_type: e.target.value as CharacterDraft["role_type"] }
                          : prev
                      )
                    }
                    className="w-full min-h-[38px] text-sm px-3 py-1.5 rounded-lg border border-[var(--border-control)] bg-[var(--bg-paper)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <option value="protagonist">{t("worldview.role.protagonist")}</option>
                    <option value="antagonist">{t("worldview.role.antagonist")}</option>
                    <option value="supporting">{t("worldview.role.supporting")}</option>
                    <option value="cameo">{t("worldview.role.cameo")}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="char-edit-status"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("common.status")}
                  </label>
                  <select
                    id="char-edit-status"
                    value={charDraft.status}
                    onChange={(e) =>
                      setCharDraft((prev) =>
                        prev
                          ? { ...prev, status: e.target.value as CharacterDraft["status"] }
                          : prev
                      )
                    }
                    className="w-full min-h-[38px] text-sm px-3 py-1.5 rounded-lg border border-[var(--border-control)] bg-[var(--bg-paper)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <option value="active">{isEn ? "Active" : "启用中"}</option>
                    <option value="archived">{t("outline.status.archived")}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="char-edit-lifestatus"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.profile.lifeStatus")}
                  </label>
                  <select
                    id="char-edit-lifestatus"
                    value={charDraft.life_status}
                    onChange={(e) =>
                      setCharDraft((prev) =>
                        prev ? { ...prev, life_status: e.target.value } : prev
                      )
                    }
                    className="w-full min-h-[38px] text-sm px-3 py-1.5 rounded-lg border border-[var(--border-control)] bg-[var(--bg-paper)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <option value="alive">{isEn ? "Alive" : "存活"}</option>
                    <option value="deceased">{isEn ? "Deceased" : "已故"}</option>
                    <option value="unknown">{isEn ? "Unknown" : "未知 / 失踪"}</option>
                    {charDraft.life_status &&
                      !["alive", "deceased", "unknown"].includes(charDraft.life_status) && (
                        <option value={charDraft.life_status}>
                          {resolveLifeStatusMeta(charDraft.life_status, isEn).label}
                        </option>
                      )}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="char-edit-faction"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.profile.faction")}
                  </label>
                  <Input
                    id="char-edit-faction"
                    value={charDraft.faction}
                    onChange={(e) =>
                      setCharDraft((prev) => (prev ? { ...prev, faction: e.target.value } : prev))
                    }
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="char-edit-abilities"
                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                >
                  {t("worldview.profile.abilities")}
                </label>
                <Input
                  id="char-edit-abilities"
                  value={charDraft.abilities}
                  onChange={(e) =>
                    setCharDraft((prev) => (prev ? { ...prev, abilities: e.target.value } : prev))
                  }
                />
              </div>
            </section>

            {/* 2. 立绘与外貌 */}
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b border-[var(--border-decorative)] pb-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("worldview.profile.groupPortrait")}
                </h3>
              </div>

              <div className="flex flex-col sm:flex-row items-start gap-4 p-3.5 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)]">
                <CharacterAvatar
                  fileId={charDraft.portrait_file_id}
                  name={charDraft.name || editingChar.name}
                  className="w-24 h-32 rounded-xl"
                  textClassName="text-2xl"
                />

                <div className="flex-1 min-w-0 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={generatingPortrait}
                      icon={<Wand2 className="w-3.5 h-3.5" />}
                      onClick={() => void handleGeneratePortrait()}
                    >
                      {generatingPortrait
                        ? t("worldview.profile.generatingPortrait")
                        : t("worldview.profile.generatePortrait")}
                    </Button>

                    {charDraft.portrait_file_id && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 className="w-3.5 h-3.5" />}
                        onClick={() => {
                          setPreviousPortraitId(charDraft.portrait_file_id);
                          setCharDraft((prev) =>
                            prev ? { ...prev, portrait_file_id: null } : prev
                          );
                        }}
                      >
                        {isEn ? "Clear" : "清除立绘"}
                      </Button>
                    )}

                    {previousPortraitId &&
                      previousPortraitId !== charDraft.portrait_file_id && (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<RotateCcw className="w-3.5 h-3.5" />}
                          onClick={() =>
                            setCharDraft((prev) =>
                              prev ? { ...prev, portrait_file_id: previousPortraitId } : prev
                            )
                          }
                        >
                          {isEn ? "Restore Previous" : "恢复原立绘"}
                        </Button>
                      )}
                  </div>

                  {portraitWarning && (
                    <div
                      role="alert"
                      className="rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 px-3 py-2 flex items-start gap-2 text-xs text-[var(--text-primary)]"
                    >
                      <AlertTriangle
                        className="w-4 h-4 text-[var(--status-warning)] shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <span className="leading-relaxed">{portraitWarning}</span>
                    </div>
                  )}

                  {portraitError != null && (
                    <ErrorPresenter error={portraitError} variant="inline" />
                  )}

                  {sortedPortraitAssets.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {isEn ? "Generated portraits (click to switch)" : "历史生成立绘（点击一键切换）"}
                      </p>
                      <div className="flex items-center gap-2 overflow-x-auto pb-1">
                        {sortedPortraitAssets.map((asset) => {
                          const selected = charDraft.portrait_file_id === asset.file_id;
                          return (
                            <button
                              type="button"
                              key={asset.id}
                              onClick={() =>
                                setCharDraft((prev) =>
                                  prev ? { ...prev, portrait_file_id: asset.file_id } : prev
                                )
                              }
                              title={asset.caption || asset.prompt || asset.file_id}
                              className={`w-11 h-14 rounded-lg overflow-hidden shrink-0 border transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                                selected
                                  ? "border-[var(--action-primary)] ring-2 ring-[var(--action-primary)]/40"
                                  : "border-[var(--border-decorative)] hover:border-[var(--border-control)]"
                              }`}
                            >
                              <AuthenticatedImage
                                src={`/v1/platform/files/${encodeURIComponent(asset.file_id)}/download`}
                                alt={asset.caption || editingChar.name}
                                loading="lazy"
                                decoding="async"
                                className="w-full h-full object-cover"
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="char-edit-appearance"
                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                >
                  {t("worldview.profile.appearance")}
                </label>
                <Textarea
                  id="char-edit-appearance"
                  rows={3}
                  value={charDraft.appearance}
                  onChange={(e) =>
                    setCharDraft((prev) => (prev ? { ...prev, appearance: e.target.value } : prev))
                  }
                />
              </div>
            </section>

            {/* 3. 人格与声音（防 OOC） */}
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b border-[var(--border-decorative)] pb-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("worldview.profile.groupVoice")}
                </h3>
              </div>

              <div>
                <label
                  htmlFor="char-edit-description"
                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                >
                  {t("worldview.inspect.bioTitle")}
                </label>
                <Textarea
                  id="char-edit-description"
                  rows={3}
                  value={charDraft.description}
                  onChange={(e) =>
                    setCharDraft((prev) => (prev ? { ...prev, description: e.target.value } : prev))
                  }
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="char-edit-personality"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.profile.personality")}
                  </label>
                  <Textarea
                    id="char-edit-personality"
                    rows={2}
                    value={charDraft.personality}
                    onChange={(e) =>
                      setCharDraft((prev) =>
                        prev ? { ...prev, personality: e.target.value } : prev
                      )
                    }
                  />
                </div>

                <div>
                  <label
                    htmlFor="char-edit-catchphrase"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.profile.catchphrase")}
                  </label>
                  <Textarea
                    id="char-edit-catchphrase"
                    rows={2}
                    value={charDraft.catchphrase}
                    onChange={(e) =>
                      setCharDraft((prev) =>
                        prev ? { ...prev, catchphrase: e.target.value } : prev
                      )
                    }
                  />
                </div>

                <div>
                  <label
                    htmlFor="char-edit-motivation"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.profile.motivation")}
                  </label>
                  <Textarea
                    id="char-edit-motivation"
                    rows={2}
                    value={charDraft.motivation}
                    onChange={(e) =>
                      setCharDraft((prev) =>
                        prev ? { ...prev, motivation: e.target.value } : prev
                      )
                    }
                  />
                </div>

                <div>
                  <label
                    htmlFor="char-edit-secret"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    {t("worldview.profile.secret")}
                  </label>
                  <Textarea
                    id="char-edit-secret"
                    rows={2}
                    value={charDraft.secret}
                    onChange={(e) =>
                      setCharDraft((prev) => (prev ? { ...prev, secret: e.target.value } : prev))
                    }
                  />
                </div>
              </div>
            </section>

            {/* 4. 关联关系速览 */}
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b border-[var(--border-decorative)] pb-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("worldview.profile.groupRelations")}
                </h3>
                <Badge variant="outline" size="sm" className="tabular-nums">
                  {connectedRelations.length}
                </Badge>
              </div>

              {pendingPeerSwitch && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--status-warning)]/40 bg-[var(--bg-paper)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <p className="text-xs text-[var(--text-primary)]">
                    {isEn
                      ? `Save changes before switching to ${pendingPeerSwitch.name}?`
                      : `切换至「${pendingPeerSwitch.name}」前是否保存当前修改？`}
                  </p>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setPendingPeerSwitch(null)}
                    >
                      {t("common.cancel")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const next = pendingPeerSwitch;
                        setPendingPeerSwitch(null);
                        openCharacterDrawer(next);
                      }}
                    >
                      {t("ui.unsavedDiscard")}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={savingChar}
                      onClick={async () => {
                        const target = pendingPeerSwitch;
                        const saved = await saveEditingCharacter();
                        if (saved) {
                          openCharacterDrawer(target);
                        }
                      }}
                    >
                      {t("common.save")}
                    </Button>
                  </div>
                </div>
              )}

              {connectedRelations.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] py-3 text-center rounded-xl border border-dashed border-[var(--border-decorative)] bg-[var(--bg-paper)]">
                  {t("worldview.profile.noRelations")}
                </p>
              ) : (
                <div className="space-y-2">
                  {connectedRelations.map((row) => {
                    const rel = row.relation;
                    const weightValue = rel
                      ? relationWeights[rel.id] ?? String(rel.weight)
                      : row.weight !== null
                        ? String(row.weight)
                        : "";
                    const weightChanged =
                      rel !== null && weightValue.trim() !== "" && Number(weightValue) !== rel.weight;

                    return (
                      <div
                        key={row.key}
                        className="px-3 py-2.5 rounded-xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex items-center gap-2 flex-wrap flex-1">
                          <Badge variant="outline" size="sm">
                            {row.predicate}
                          </Badge>
                          <ArrowRight
                            className={`w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 ${
                              row.direction === "incoming" ? "rotate-180" : ""
                            }`}
                            aria-hidden="true"
                          />
                          {row.peerChar ? (
                            <button
                              type="button"
                              onClick={() => handleClickPeerCharacter(row.peerChar)}
                              className="text-xs font-semibold text-[var(--action-primary)] hover:underline truncate cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded"
                            >
                              {row.peerName}
                            </button>
                          ) : (
                            <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                              {row.peerName}
                            </span>
                          )}
                        </div>

                        {rel && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {isEn ? "Weight" : "权重"}
                            </span>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              aria-label={`${row.peerName} ${isEn ? "weight" : "关系权重"}`}
                              value={weightValue}
                              onChange={(e) =>
                                setRelationWeights((prev) => ({
                                  ...prev,
                                  [rel.id]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || isImeComposing(e)) return;
                                if (e.key === "Enter" && weightChanged) {
                                  void handleSaveRelationWeight(rel);
                                }
                              }}
                              className="w-14 h-7 px-2 text-xs text-right tabular-nums rounded-md border border-[var(--border-control)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                            />
                            {weightChanged && (
                              <Button
                                size="sm"
                                variant="primary"
                                loading={savingRelationId === rel.id}
                                icon={<Check className="w-3 h-3" />}
                                aria-label={t("common.save")}
                                onClick={() => void handleSaveRelationWeight(rel)}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </Drawer>

      {/* 词条与通用图节点检视模态框 */}
      <Modal
        open={inspectedEntity !== null}
        onClose={() => setInspectedEntity(null)}
        maxWidth="lg"
        title={
          inspectedEntity?.kind === "lore"
            ? inspectedEntity.item.title
            : inspectedEntity?.label
        }
        subtitle={
          inspectedEntity?.kind === "lore"
            ? t("worldview.inspect.lore")
            : t("worldview.inspect.node")
        }
        footer={
          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setInspectedEntity(null)}>
              {t("common.close")}
            </Button>
          </div>
        }
      >
        {inspectedEntity?.kind === "lore" && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-[var(--status-success)]" />
              <Badge variant="outline" size="sm">
                {inspectedEntity.item.category}
              </Badge>
              <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
                rev.{inspectedEntity.item.revision}
              </span>
            </div>
            <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
              {inspectedEntity.item.content || inspectedEntity.item.description}
            </p>
          </div>
        )}

        {inspectedEntity?.kind === "graphNode" && (
          <div className="space-y-3">
            <Badge variant="outline" size="sm">
              {inspectedEntity.nodeType}
            </Badge>
            <p className="text-xs text-[var(--text-muted)] font-mono">
              ID: {inspectedEntity.id}
            </p>
          </div>
        )}

        {inspectedRelatedEdges.length > 0 && (
          <div className="mt-5 pt-4 border-t border-[var(--border-subtle)] space-y-2">
            <h4 className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wider">
              {t("worldview.inspect.edgesTitle", String(inspectedRelatedEdges.length))}
            </h4>
            <div className="space-y-1.5">
              {inspectedRelatedEdges.map((edge, idx) => {
                const raw = edge as unknown as {
                  source?: string;
                  target?: string;
                  label?: string;
                  subject_id?: string;
                  object_id?: string;
                  predicate?: string;
                };
                const source = raw.source || raw.subject_id || "";
                const target = raw.target || raw.object_id || "";
                const label = raw.label || raw.predicate || t("worldview.inspect.edgeFallback");
                return (
                  <div
                    key={idx}
                    className="text-xs px-3 py-2 rounded-lg bg-[var(--bg-paper)] border border-[var(--border-subtle)] flex items-center justify-between gap-2"
                  >
                    <span className="text-[var(--text-primary)] font-medium truncate">
                      {label}
                    </span>
                    <span className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                      {source} → {target}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
