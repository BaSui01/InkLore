import React, { Suspense, lazy, useState, useEffect, useRef, useCallback } from "react";
import {
  Activity,
  BookOpen,
  ArrowLeft,
  Edit3,
  Search,
  Bot,
  History,
  Sparkles,
  FileText,
  CloudUpload,
  Plus,
  X,
  Maximize2,
} from "lucide-react";
import {
  Button,
  ErrorPresenter,
  StatusBanner,
  cn,
  useTheme,
  useToast,
  isImeComposing,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { RecoveryRepository, type RecoverySnapshot } from "@inklore/recovery";
import { useTranslation } from "@inklore/i18n";
import {
  AgentApprovalMode,
  ArtifactView,
  Volume,
  Chapter,
  ChapterDiff,
  ChapterVersionSummary,
  Character,
  LoreEntry,
  Novel,
  LlmModel,
  type WorkspaceChangedPayload,
  isApiError,
  isValidRevision,
} from "@inklore/contracts";
import { useWorkspaceSync } from "../context/WorkspaceSyncContext";
import { useCreatorSession } from "../context/CreatorSessionContext";
import { countCodePoints, normalizeLf, downloadEditorDraft } from "./editorText";
import { EDITOR_FONT_STACKS, useWorkbenchPrefs } from "../features/agent-workbench";
import { AgentWorkbench } from "./AgentWorkbench";
import { EditorSidebar } from "../components/editor/EditorSidebar";
import { EditorTopBar } from "../components/editor/EditorTopBar";
import { WritingProgress } from "../components/WritingProgress";
import { EditorSecondaryModals } from "../components/editor/EditorSecondaryModals";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  clampSidebarWidth,
  deleteChapterRecoveryDrafts,
  formatRecoveryHHMM,
  readStoredWorkbenchOpen,
  writeStoredWorkbenchOpen,
  type MobileTab,
} from "../components/editor/editorRouteUtils";
import { CharacterCardPanel } from "../components/editor/CharacterCardPanel";
import { WorldviewDetailPanel } from "../components/editor/WorldviewDetailPanel";
import { WorldviewGraphPanel } from "../components/editor/WorldviewGraphPanel";
import { OutlineDetailPanel } from "../components/editor/OutlineDetailPanel";
import { DocsDetailPanel } from "../components/editor/DocsDetailPanel";
import { ChapterVersionPanel } from "../components/editor/ChapterVersionDrawer";
import { useEditorExtraDomains } from "../components/editor/useEditorExtraDomains";
import {
  getCenterSelectionKey,
  removeCenterTab,
  upsertCenterTab,
  type CenterWorkspaceSelection,
} from "../components/editor/workspaceSelection";
import {
  CenterWorkspaceTabBar,
  type CenterWorkspaceTabMeta,
} from "../components/editor/CenterWorkspaceTabBar";
import { PlainTextEditor, type SelectionAIAction } from "./PlainTextEditor";
import { CreatorCommandPalette, type CommandPaletteAction } from "../components/CreatorCommandPalette";
import { parseEditorPanel, type EditorPanelTarget } from "../navigation";

const PacingAnalysisPanel = lazy(() =>
  import("../components/editor/PacingAnalysisPanel").then((m) => ({ default: m.PacingAnalysisPanel }))
);
const InspirationPanel = lazy(() =>
  import("../components/knowledge/InspirationPanel").then((m) => ({ default: m.InspirationPanel }))
);

function resolvePanelPreset(
  panel: EditorPanelTarget | null | undefined,
  hasNovel: boolean
): {
  tab: "settings" | "outline" | "catalog" | "docs";
  center: CenterWorkspaceSelection;
} {
  switch (panel) {
    case "outline":
      return { tab: "outline", center: { kind: "chapter" } };
    case "worldview":
      return { tab: "settings", center: { kind: "worldview_graph" } };
    case "knowledge":
      return { tab: "docs", center: hasNovel ? { kind: "chapter" } : { kind: "inspiration" } };
    case "analysis":
      return { tab: "outline", center: { kind: "pacing_analysis" } };
    default:
      return { tab: "catalog", center: { kind: "chapter" } };
  }
}

export interface EditorRouteProps {
  novelId: string;
  initialPanel?: EditorPanelTarget | null;
  initialAgentLaunch?: {
    role: "architect" | "writer";
    instruction?: string;
    definitionId?: string;
    workflowId?: string;
    initialApprovalMode?: AgentApprovalMode;
    approvalMode?: AgentApprovalMode;
    autoStart?: boolean;
  } | null;
  onConsumeAgentLaunch?: () => void;
  onNovelBound?: (novelId: string) => void;
  onBack: () => void;
}

function readStoredWorkspaceTabs(
  novelId: string,
  fallbackSelection: CenterWorkspaceSelection
): { tabs: CenterWorkspaceSelection[]; active: CenterWorkspaceSelection } {
  const defaultState = {
    tabs:
      fallbackSelection.kind === "chapter"
        ? [{ kind: "chapter" as const }]
        : [{ kind: "chapter" as const }, fallbackSelection],
    active: fallbackSelection,
  };
  if (!novelId || typeof window === "undefined") return defaultState;
  try {
    const raw = window.sessionStorage.getItem(`inklore:creator-tabs:${novelId}`);
    if (!raw) return defaultState;
    const parsed = JSON.parse(raw) as {
      tabs?: CenterWorkspaceSelection[];
      activeKey?: string;
    };
    if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return defaultState;
    let tabs = parsed.tabs.filter((item) => item && typeof item.kind === "string");
    if (!tabs.some((item) => item.kind === "chapter")) {
      tabs = [{ kind: "chapter" }, ...tabs];
    }
    if (fallbackSelection.kind !== "chapter") {
      tabs = upsertCenterTab(tabs, fallbackSelection);
      return { tabs, active: fallbackSelection };
    }
    const matchedActive =
      (parsed.activeKey
        ? tabs.find((item) => getCenterSelectionKey(item) === parsed.activeKey)
        : undefined) ?? tabs[0];
    return { tabs, active: matchedActive };
  } catch {
    return defaultState;
  }
}

export function EditorRoute({
  novelId,
  initialPanel,
  initialAgentLaunch,
  onConsumeAgentLaunch,
  onNovelBound,
  onBack,
}: EditorRouteProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const { isAuthenticated, principal } = useCreatorSession();
  const [boundNovelId, setBoundNovelId] = useState(novelId);
  useEffect(() => {
    if (novelId) setBoundNovelId(novelId);
  }, [novelId]);
  const effectiveNovelId = novelId || boundNovelId;
  const resolvedInitialPanel =
    initialPanel ?? parseEditorPanel(new URL(window.location.href).searchParams.get("panel")) ?? null;
  const prevNovelIdRef = useRef(effectiveNovelId);
  useEffect(() => {
    if (prevNovelIdRef.current !== effectiveNovelId) {
      if (prevNovelIdRef.current) {
        const restored = readStoredWorkspaceTabs(effectiveNovelId, { kind: "chapter" });
        setCenterTabs(restored.tabs);
        setCenterSelectionState(restored.active);
      }
      prevNovelIdRef.current = effectiveNovelId;
    }
  }, [effectiveNovelId]);

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 768px)").matches
      : true
  );
  const [isWideDesktop, setIsWideDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1180px)").matches
      : true
  );
  const [workbenchOpen, setWorkbenchOpen] = useState(() => {
    const params = new URL(window.location.href).searchParams;
    if (
      params.has("agentRun") ||
      params.has("agentCreate") ||
      params.get("agentOpen") === "1" ||
      Boolean(initialAgentLaunch)
    ) {
      return true;
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      if (window.matchMedia("(min-width: 768px)").matches) {
        return readStoredWorkbenchOpen() ?? true;
      }
    }
    return false;
  });
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
    if (resolvedInitialPanel) return true;
    if (window.matchMedia("(min-width: 1180px)").matches) return true;
    if (!window.matchMedia("(min-width: 768px)").matches) return false;
    const params = new URL(window.location.href).searchParams;
    const agentStartsOpen =
      params.has("agentRun") ||
      params.has("agentCreate") ||
      params.get("agentOpen") === "1" ||
      Boolean(initialAgentLaunch) ||
      (readStoredWorkbenchOpen() ?? true);
    return !agentStartsOpen;
  });
  const [zenMode, setZenMode] = useState(false);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>("writing");

  const workbenchOpenRef = useRef(workbenchOpen);
  workbenchOpenRef.current = workbenchOpen;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const desktopMq = window.matchMedia("(min-width: 768px)");
    const wideMq = window.matchMedia("(min-width: 1180px)");
    const handleChange = () => {
      setIsDesktop(desktopMq.matches);
      setIsWideDesktop(wideMq.matches);
      if (!desktopMq.matches) {
        setSidebarOpen(false);
      } else if (wideMq.matches) {
        setSidebarOpen(true);
      } else {
        setSidebarOpen(!workbenchOpenRef.current);
      }
    };
    handleChange();
    desktopMq.addEventListener("change", handleChange);
    wideMq.addEventListener("change", handleChange);
    return () => {
      desktopMq.removeEventListener("change", handleChange);
      wideMq.removeEventListener("change", handleChange);
    };
  }, []);

  useEffect(() => {
    if (workbenchOpen && isDesktop && !isWideDesktop) {
      setSidebarOpen(false);
    }
  }, [workbenchOpen, isDesktop, isWideDesktop]);

  const [activeTab, setActiveTab] = useState<"settings" | "outline" | "catalog" | "docs">(
    () => resolvePanelPreset(resolvedInitialPanel, Boolean(effectiveNovelId)).tab
  );
  const [sidebarRefreshSeq, setSidebarRefreshSeq] = useState(0);
  const initialTabState = useRef(
    readStoredWorkspaceTabs(
      effectiveNovelId,
      resolvePanelPreset(resolvedInitialPanel, Boolean(effectiveNovelId)).center
    )
  ).current;
  const [centerSelection, setCenterSelectionState] = useState<CenterWorkspaceSelection>(
    initialTabState.active
  );
  const [centerTabs, setCenterTabs] = useState<CenterWorkspaceSelection[]>(initialTabState.tabs);

  useEffect(() => {
    if (!effectiveNovelId || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        `inklore:creator-tabs:${effectiveNovelId}`,
        JSON.stringify({
          tabs: centerTabs,
          activeKey: getCenterSelectionKey(centerSelection),
        })
      );
    } catch {
      // Ignore storage quota or private mode failures.
    }
  }, [effectiveNovelId, centerTabs, centerSelection]);
  const setCenterSelection = useCallback((next: CenterWorkspaceSelection) => {
    setCenterSelectionState(next);
    setCenterTabs((prev) => upsertCenterTab(prev, next));
  }, []);
  const handleCloseCenterTab = useCallback(
    (tabKey: string) => {
      setCenterTabs((prev) => {
        const result = removeCenterTab(prev, tabKey, centerSelection);
        setCenterSelectionState(result.active);
        return result.tabs;
      });
    },
    [centerSelection]
  );
  const mountedPanelRef = useRef(true);
  useEffect(() => {
    if (mountedPanelRef.current) {
      mountedPanelRef.current = false;
      return;
    }
    if (!initialPanel) return;
    const preset = resolvePanelPreset(initialPanel, Boolean(effectiveNovelId));
    setActiveTab(preset.tab);
    setCenterSelection(preset.center);
    setSidebarOpen(true);
  }, [initialPanel]);
  const [fontSize, setFontSize] = useState(18);
  const initialAgentRole = (() => {
    if (initialAgentLaunch?.role) return initialAgentLaunch.role;
    const param = new URL(window.location.href).searchParams.get("agentRole");
    return param === "architect" || param === "writer" ? param : undefined;
  })();
  const initialApprovalMode = (() => {
    if (initialAgentLaunch?.initialApprovalMode) return initialAgentLaunch.initialApprovalMode;
    if (initialAgentLaunch?.approvalMode) return initialAgentLaunch.approvalMode;
    const param = new URL(window.location.href).searchParams.get("approvalMode");
    if (
      param === "decision_auto" ||
      param === "yolo" ||
      param === "high_risk_only" ||
      param === "review_all"
    ) {
      return param;
    }
    return undefined;
  })();
  const [agentInteractionPending, setAgentInteractionPending] = useState(false);
  const [workbenchSelection, setWorkbenchSelection] = useState<{
    text: string;
    startOffset: number;
    endOffset: number;
  } | null>(null);
  const [availableModels, setAvailableModels] = useState<LlmModel[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelsError, setModelsError] = useState<unknown>(null);
  const [agentModelSettingsOpen, setAgentModelSettingsOpen] = useState(false);
  const [remoteChapterUpdateBanner, setRemoteChapterUpdateBanner] = useState<{
    title: string;
    action: string;
  } | null>(null);
  const [inlineTitleEditing, setInlineTitleEditing] = useState(false);
  const [inlineTitleValue, setInlineTitleValue] = useState("");
  const [selectionPrompt, setSelectionPrompt] = useState<string | null>(null);
  const [selectionTaskKind, setSelectionTaskKind] = useState<string | null>(null);
  const [selectionDefinitionKey, setSelectionDefinitionKey] = useState<string | null>(null);
  const { versions: syncVersions, subscribeChange } = useWorkspaceSync();
  const { prefs: workbenchPrefs, updatePrefs: updateWorkbenchPrefs } = useWorkbenchPrefs();
  const autoSaveDelayMsRef = useRef<number>((workbenchPrefs.editorAutoSaveSeconds ?? 3) * 1000);
  useEffect(() => {
    autoSaveDelayMsRef.current = (workbenchPrefs.editorAutoSaveSeconds ?? 3) * 1000;
  }, [workbenchPrefs.editorAutoSaveSeconds]);
  const sidebarWidth = workbenchPrefs.navWidth;

  // 纯文本正文内容（遵循 00基线§2 与 03分册§2）
  const [bodyText, setBodyText] = useState("");

  // 真实后端实体状态
  const [novel, setNovel] = useState<Novel | null>(null);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [activeChapter, setActiveChapter] = useState<Chapter | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [lore, setLore] = useState<LoreEntry[]>([]);
  const {
    outlineNodes,
    setOutlineNodes,
    beats,
    setBeats,
    scenes,
    setScenes,
    clues,
    setClues,
    relations,
    setRelations,
    knowledgeDocs,
    setKnowledgeDocs,
    mediaAssets,
    setMediaAssets,
    extraLoading,
    extraError,
    loadExtraDomains,
  } = useEditorExtraDomains(effectiveNovelId, sidebarRefreshSeq);
  const selectedCharacter =
    centerSelection.kind === "character"
      ? characters.find((c) => c.id === centerSelection.id) ?? null
      : null;
  const selectedLore =
    centerSelection.kind === "lore"
      ? lore.find((l) => l.id === centerSelection.id) ?? null
      : null;
  const selectedRelation =
    centerSelection.kind === "relation"
      ? relations.find((r) => r.id === centerSelection.id) ?? null
      : null;
  const selectedOutlineNode =
    centerSelection.kind === "outline_node"
      ? outlineNodes.find((n) => n.id === centerSelection.id) ?? null
      : null;
  const selectedOutlineBeat =
    centerSelection.kind === "outline_beat"
      ? beats.find((b) => b.id === centerSelection.id) ?? null
      : null;
  const selectedScene =
    centerSelection.kind === "scene"
      ? scenes.find((s) => s.id === centerSelection.id) ?? null
      : null;
  const selectedClue =
    centerSelection.kind === "clue"
      ? clues.find((c) => c.id === centerSelection.id) ?? null
      : null;
  const selectedKnowledgeDoc =
    centerSelection.kind === "knowledge_doc"
      ? knowledgeDocs.find((d) => d.id === centerSelection.id) ?? null
      : null;
  const selectedMediaAsset =
    centerSelection.kind === "media_asset"
      ? mediaAssets.find((m) => m.id === centerSelection.id) ?? null
      : null;
  const [currentRevision, setCurrentRevision] = useState<number | null>(null);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "unsaved">("unsaved");
  const [lastSaveTime, setLastSaveTime] = useState("");
  const [loadError, setLoadError] = useState<unknown>(null);
  const [bodyLoadError, setBodyLoadError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const accessDeniedRef = useRef(false);
  const [chaptersLoaded, setChaptersLoaded] = useState(false);
  const [charactersLoaded, setCharactersLoaded] = useState(false);
  const [bodyLoading, setBodyLoading] = useState(false);
  const [loadedChapterId, setLoadedChapterId] = useState<string | null>(null);
  const [switchBlocked, setSwitchBlocked] = useState(false);

  // 409 版本冲突处理状态
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  // 章节确认入账弹窗状态
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [complianceModalOpen, setComplianceModalOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const [createChapterModalOpen, setCreateChapterModalOpen] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState("");
  const [creatingChapter, setCreatingChapter] = useState(false);
  const [createChapterError, setCreateChapterError] = useState<unknown>(null);

  // 章节记忆锚点条状态（故事时间 / 章纲 / 写后滚动摘要）
  const [memoryStripOpen, setMemoryStripOpen] = useState(false);
  const [memoryStoryTime, setMemoryStoryTime] = useState("");
  const [memoryOutlineSummary, setMemoryOutlineSummary] = useState("");
  const [memoryChapterSummary, setMemoryChapterSummary] = useState("");
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [savingMemory, setSavingMemory] = useState(false);
  const [memoryError, setMemoryError] = useState<unknown>(null);
  const memoryChapterIdRef = useRef<string | null>(null);

  // 章节版本历史、Diff 与回滚状态
  const [chapterVersions, setChapterVersions] = useState<ChapterVersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<unknown>(null);
  const [diffPreview, setDiffPreview] = useState<{
    fromVersion: ChapterVersionSummary;
    toVersion: ChapterVersionSummary;
    diff: ChapterDiff;
    leftBody: string;
    rightBody: string;
  } | null>(null);
  const [rollbackConfirmOpen, setRollbackConfirmOpen] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const versionsTokenRef = useRef(0);

  // 本地离线草稿恢复状态
  const [recoveryDraft, setRecoveryDraft] = useState<{
    snapshot: RecoverySnapshot;
    serverBody: string;
    serverRevision: number;
  } | null>(null);
  const [recoveryDiffOpen, setRecoveryDiffOpen] = useState(false);
  const [clearingRecovery, setClearingRecovery] = useState(false);

  const api = getApiSDK();
  const sidebarRef = useRef<HTMLElement>(null);
  const mainPaneRef = useRef<HTMLElement>(null);
  const [isResizingMainPane, setIsResizingMainPane] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryRepoRef = useRef<RecoveryRepository | null>(null);
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const principalRef = useRef(principal);
  principalRef.current = principal;
  const isComposingRef = useRef(false);
  const applyingServerBodyRef = useRef(false);
  const activeChapterRef = useRef<Chapter | null>(null);
  const loadedChapterIdRef = useRef<string | null>(null);
  const revisionRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const editGenerationRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const saveErrorRef = useRef<unknown>(null);
  const listLoadTokenRef = useRef(0);
  const bodyLoadTokenRef = useRef(0);
  const bodyTextRef = useRef(bodyText);
  bodyTextRef.current = bodyText;

  const getRecoveryRepo = useCallback(() => {
    if (!recoveryRepoRef.current) {
      recoveryRepoRef.current = new RecoveryRepository();
    }
    return recoveryRepoRef.current;
  }, []);

  const saveIntentRef = useRef<{
    chapterId: string;
    body: string;
    expectedRevision: number;
    idempotencyKey: string;
    generation: number;
  } | null>(null);

  // Unicode 码点字数统计（不含空白字符）
  const wordCount = countCodePoints(bodyText) || (activeChapter?.word_count || 0);
  const chapterMinWords = workbenchPrefs.chapterMinWords || 1500;
  const chapterTargetWords = workbenchPrefs.chapterTargetWords || 2500;
  const chapterMaxWords = workbenchPrefs.chapterMaxWords || 4000;
  const wordCountStatus: "under" | "ok" | "over" =
    wordCount < chapterMinWords ? "under" : wordCount > chapterMaxWords ? "over" : "ok";

  // Desktop left sidebar splitter drag
  const handleSidebarSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDesktop || e.button !== 0) return;
      e.preventDefault();
      const sidebarEl = sidebarRef.current;
      if (!sidebarEl) return;

      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
      setIsResizingSidebar(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const rect = sidebarEl.getBoundingClientRect();
        const nextWidth = clampSidebarWidth(Math.round(moveEvent.clientX - rect.left));
        updateWorkbenchPrefs({ navWidth: nextWidth });
      };

      const cleanup = () => {
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        setIsResizingSidebar(false);
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [isDesktop, updateWorkbenchPrefs]
  );

  // Desktop right-side main writing pane splitter drag when assistant is centered (agentFirst)
  const handleMainSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDesktop || e.button !== 0) return;
      e.preventDefault();
      const mainEl = mainPaneRef.current;
      if (!mainEl) return;

      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
      setIsResizingMainPane(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const rect = mainEl.getBoundingClientRect();
        const navUsed = sidebarOpen ? sidebarWidth : 0;
        const maxAllowed = Math.max(360, window.innerWidth - navUsed - 360);
        const nextWidth = Math.max(
          360,
          Math.min(maxAllowed, Math.round(rect.right - moveEvent.clientX))
        );
        updateWorkbenchPrefs({ sideWidth: nextWidth });
      };

      const cleanup = () => {
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        setIsResizingMainPane(false);
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [isDesktop, sidebarOpen, sidebarWidth, updateWorkbenchPrefs]
  );

  const handleMainSplitterDoubleClick = useCallback(() => {
    updateWorkbenchPrefs({ sideWidth: 480 });
  }, [updateWorkbenchPrefs]);

  const handleMainSplitterKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!isDesktop) return;
      const navUsed = sidebarOpen ? sidebarWidth : 0;
      const maxAllowed = Math.max(360, window.innerWidth - navUsed - 360);
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        updateWorkbenchPrefs({
          sideWidth: Math.min(maxAllowed, Math.max(360, workbenchPrefs.sideWidth + 24)),
        });
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        updateWorkbenchPrefs({
          sideWidth: Math.min(maxAllowed, Math.max(360, workbenchPrefs.sideWidth - 24)),
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        updateWorkbenchPrefs({ sideWidth: 480 });
      }
    },
    [isDesktop, sidebarOpen, sidebarWidth, workbenchPrefs.sideWidth, updateWorkbenchPrefs]
  );

  const handleSidebarSplitterDoubleClick = useCallback(() => {
    updateWorkbenchPrefs({ navWidth: DEFAULT_SIDEBAR_WIDTH });
  }, [updateWorkbenchPrefs]);

  const handleSidebarSplitterKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      updateWorkbenchPrefs({ navWidth: clampSidebarWidth(sidebarWidth - 10) });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      updateWorkbenchPrefs({ navWidth: clampSidebarWidth(sidebarWidth + 10) });
    } else if (e.key === "Home") {
      e.preventDefault();
      updateWorkbenchPrefs({ navWidth: MIN_SIDEBAR_WIDTH });
    } else if (e.key === "End") {
      e.preventDefault();
      updateWorkbenchPrefs({ navWidth: MAX_SIDEBAR_WIDTH });
    } else if (e.key === "Enter") {
      e.preventDefault();
      updateWorkbenchPrefs({ navWidth: DEFAULT_SIDEBAR_WIDTH });
    }
  }, [sidebarWidth, updateWorkbenchPrefs]);

  // 正文变动处理
  const handleBodyChange = (newText: string) => {
    setBodyText(newText);
    if (
      !loadedChapterIdRef.current ||
      applyingServerBodyRef.current ||
      loadedChapterIdRef.current !== activeChapterRef.current?.id
    ) {
      return;
    }
    dirtyRef.current = true;
    editGenerationRef.current += 1;
    setSaveStatus("unsaved");

    if (isApiError(saveErrorRef.current) && [400, 422].includes(saveErrorRef.current.httpStatus)) {
      saveIntentRef.current = null;
      saveErrorRef.current = null;
      setSaveError(null);
    }

    if (isComposingRef.current) return;

    if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    recoveryTimerRef.current = setTimeout(() => {
      const currentPrincipal = principalRef.current;
      const chapter = activeChapterRef.current;
      if (
        !isAuthenticatedRef.current ||
        !currentPrincipal?.tenant_id ||
        !currentPrincipal?.user_id ||
        !chapter ||
        !dirtyRef.current ||
        isComposingRef.current ||
        loadedChapterIdRef.current !== chapter.id ||
        !isValidRevision(revisionRef.current)
      ) {
        return;
      }
      const chapterHash =
        (chapter as Chapter & { content_hash?: string }).content_hash ?? "";
      void getRecoveryRepo()
        .saveDraft({
          tenant_id: currentPrincipal.tenant_id,
          user_id: currentPrincipal.user_id,
          novel_id: effectiveNovelId,
          chapter_id: chapter.id,
          base_revision: revisionRef.current,
          base_hash: chapterHash,
          title: chapter.title,
          draft: bodyTextRef.current,
        })
        .catch((err) => {
          reportSafeDiagnostic("creator.recovery_save_failed", err);
        });
    }, 2000);

    if (saveErrorRef.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const delayMs = autoSaveDelayMsRef.current;
    if (delayMs > 0) {
      saveTimerRef.current = setTimeout(() => {
        if (!isComposingRef.current) void handleAutoSave(newText);
      }, delayMs);
    }
  };

  // 只读资源独立落位；失败只保留旧快照，绝不将错误转换成业务空列表。
  const loadNovelData = async (targetNovelId = effectiveNovelId) => {
    if (!targetNovelId) return;
    const token = ++listLoadTokenRef.current;
    const [novelResult, orgResult, charactersResult, loreResult] =
      await Promise.allSettled([
        api.content.getNovel(targetNovelId),
        api.content.getOrganization(targetNovelId),
        api.worldview.listCharacters(targetNovelId),
        api.worldview.listLore(targetNovelId),
      ]);
    if (token !== listLoadTokenRef.current) return;

    const failures = [novelResult, orgResult, charactersResult, loreResult].filter(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    const denied = failures.find(
      ({ reason }) => isApiError(reason) && [403, 404].includes(reason.httpStatus)
    );
    if (denied) {
      accessDeniedRef.current = true;
      setAccessDenied(true);
    }
    const invalidNovel = novelResult.status === "fulfilled" && novelResult.value?.id !== targetNovelId;
    if (novelResult.status === "fulfilled" && !denied && !invalidNovel) {
      setNovel(novelResult.value);
      if (orgResult.status === "fulfilled") setVolumes(orgResult.value.volumes);
      if (charactersResult.status === "fulfilled") {
        setCharacters(charactersResult.value);
        setCharactersLoaded(true);
      }
      if (loreResult.status === "fulfilled") setLore(loreResult.value);
      if (orgResult.status === "fulfilled") {
        const items = orgResult.value.chapters;
        const current = activeChapterRef.current;
        const stillPresent = items.find((chapter) => chapter.id === current?.id);
        if (
          current &&
          !stillPresent &&
          (dirtyRef.current || saveInFlightRef.current || saveIntentRef.current)
        ) {
          setSwitchBlocked(true);
        } else {
          setChapters(items);
          setChaptersLoaded(true);
          if (stillPresent) {
            activeChapterRef.current = stillPresent;
            setActiveChapter(stillPresent);
          } else if (items.length > 0) {
            const params = new URL(window.location.href).searchParams;
            const persistedChapterId = params.get("agentChapter") || params.get("chapterId");
            const persistedChapter = persistedChapterId
              ? items.find((chapter) => chapter.id === persistedChapterId)
              : undefined;
            selectChapter(persistedChapter ?? items[0], { preserveCenter: true });
          } else {
            bodyLoadTokenRef.current += 1;
            activeChapterRef.current = null;
            loadedChapterIdRef.current = null;
            revisionRef.current = null;
            setActiveChapter(null);
            setLoadedChapterId(null);
            setCurrentRevision(null);
            applyingServerBodyRef.current = true;
            try {
              setBodyText("");
            } finally {
              applyingServerBodyRef.current = false;
            }
          }
        }
      }
      if (failures.length === 0) {
        accessDeniedRef.current = false;
        setAccessDenied(false);
      }
    }
    setLoadError(
      denied?.reason ?? failures[0]?.reason ?? (invalidNovel ? new Error("Invalid novel response") : null)
    );
  };

  useEffect(() => {
    void loadNovelData(effectiveNovelId);
    return () => {
      listLoadTokenRef.current += 1;
      bodyLoadTokenRef.current += 1;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    };
  }, [effectiveNovelId]);

  useEffect(() => {
    let alive = true;
    setModelsLoaded(false);
    setModelsError(null);
    api.llm
      .listModels({ limit: 50 })
      .then((models) => {
        if (!alive) return;
        const active = (models || []).filter(
          (m) =>
            (m.model_type === "llm" || m.model_type === "decision") &&
            m.enabled !== false &&
            m.status !== "offline"
        );
        setAvailableModels(active);
        setModelsLoaded(true);
      })
      .catch((err) => {
        if (!alive) return;
        reportSafeDiagnostic("creator.models_load_failed", err);
        setModelsError(err);
        setModelsLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [api]);

  // 切换章节前先保住当前草稿；新章节正文未读取成功时绝不展示旧章正文。
  // 允许在 Agent 运行期间自由切换章节或点击刷新工作区，不再强行拦截。
  const selectChapter = (chapter: Chapter, options?: { preserveCenter?: boolean }) => {
    if (
      chapter.id !== activeChapterRef.current?.id &&
      (dirtyRef.current || saveInFlightRef.current || saveIntentRef.current)
    ) {
      setSwitchBlocked(true);
      toast.warning(t("editor.switchBlocked"));
      return;
    }
    if (!options?.preserveCenter) {
      setCenterSelection({ kind: "chapter" });
    }
    if (chapter.id === loadedChapterIdRef.current && !bodyLoadError) {
      if (!isDesktop && !options?.preserveCenter) setMobileTab("writing");
      return;
    }
    if (activeChapterRef.current && activeChapterRef.current.id !== chapter.id && !agentInteractionPending) {
      const url = new URL(window.location.href);
      for (const key of ["agentRun", "agentCreate", "agentChapter"]) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, "", url);
      if (!isDesktop && !options?.preserveCenter) setWorkbenchOpen(false);
    }
    if (recoveryTimerRef.current) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
    setRecoveryDraft(null);
    setRecoveryDiffOpen(false);
    activeChapterRef.current = chapter;
    setActiveChapter(chapter);
    setSwitchBlocked(false);
    if (!isDesktop && !options?.preserveCenter) setMobileTab("writing");
    void loadChapterBody(chapter.id);
  };

  const loadChapterBody = async (chapterId: string) => {
    if (dirtyRef.current || saveInFlightRef.current || saveIntentRef.current || accessDeniedRef.current)
      return;
    const token = ++bodyLoadTokenRef.current;
    setBodyLoading(true);
    setBodyLoadError(null);
    setRecoveryDraft(null);
    setRecoveryDiffOpen(false);
    try {
      const res = await api.content.getChapterBody(chapterId);
      if (token !== bodyLoadTokenRef.current || activeChapterRef.current?.id !== chapterId) return;
      if (
        res.chapter?.id !== chapterId ||
        !isValidRevision(res.chapter.revision) ||
        typeof res.body !== "string"
      ) {
        throw new Error("Invalid chapter body response");
      }
      if (dirtyRef.current || saveInFlightRef.current || accessDeniedRef.current) return;
      applyingServerBodyRef.current = true;
      try {
        setBodyText(res.body);
      } finally {
        applyingServerBodyRef.current = false;
      }
      loadedChapterIdRef.current = chapterId;
      revisionRef.current = res.chapter.revision;
      setLoadedChapterId(chapterId);
      setCurrentRevision(res.chapter.revision);
      setLastSaveTime("");
      setSaveStatus("saved");
      setBodyLoadError(null);

      const currentPrincipal = principalRef.current;
      if (
        isAuthenticatedRef.current &&
        currentPrincipal?.tenant_id &&
        currentPrincipal?.user_id
      ) {
        try {
          const snapshot = await getRecoveryRepo().loadLatestDraft(
            currentPrincipal.tenant_id,
            currentPrincipal.user_id,
            effectiveNovelId,
            chapterId
          );
          if (
            token !== bodyLoadTokenRef.current ||
            activeChapterRef.current?.id !== chapterId ||
            dirtyRef.current
          ) {
            return;
          }
          if (snapshot) {
            const differsFromServer = normalizeLf(snapshot.draft) !== normalizeLf(res.body);
            const savedAtMs = new Date(snapshot.saved_at).getTime();
            const serverUpdatedMs = new Date(res.chapter.updated_at).getTime();
            const isNewerThanServer =
              Number.isFinite(savedAtMs) &&
              (!Number.isFinite(serverUpdatedMs) || savedAtMs > serverUpdatedMs);
            const hasUnsyncedChanges =
              snapshot.base_revision >= res.chapter.revision && snapshot.draft.length > 0;
            if (differsFromServer && (isNewerThanServer || hasUnsyncedChanges)) {
              setRecoveryDraft({
                snapshot,
                serverBody: res.body,
                serverRevision: res.chapter.revision,
              });
            }
          }
        } catch (recoveryErr) {
          reportSafeDiagnostic("creator.recovery_load_failed", recoveryErr);
        }
      }
    } catch (err) {
      if (token !== bodyLoadTokenRef.current || activeChapterRef.current?.id !== chapterId) return;
      reportSafeDiagnostic("creator.body_load_failed", err);
      setBodyLoadError(err);
      if (isApiError(err) && [403, 404].includes(err.httpStatus)) {
        accessDeniedRef.current = true;
        setAccessDenied(true);
      }
    } finally {
      if (token === bodyLoadTokenRef.current) setBodyLoading(false);
    }
  };

  useEffect(() => {
    const warnBeforeLeave = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !saveInFlightRef.current && !saveIntentRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeave);
    return () => window.removeEventListener("beforeunload", warnBeforeLeave);
  }, []);

  // 每次写只冻结一份 payload/key。规范化为 LF 换行，支持 409 冲突核对。
  const handleAutoSave = useCallback(async (rawText?: string, retry = false) => {
    const chapter = activeChapterRef.current;
    const textToSave = rawText !== undefined ? rawText : bodyTextRef.current;
    if (
      !chapter ||
      loadedChapterIdRef.current !== chapter.id ||
      !isValidRevision(revisionRef.current) ||
      isComposingRef.current ||
      saveInFlightRef.current ||
      accessDeniedRef.current ||
      (saveErrorRef.current && !retry)
    ) {
      return;
    }
    if (!dirtyRef.current && !saveIntentRef.current) return;

    const normalizedBody = normalizeLf(textToSave);
    const intent = saveIntentRef.current ?? {
      chapterId: chapter.id,
      body: normalizedBody,
      expectedRevision: revisionRef.current,
      idempotencyKey: crypto.randomUUID(),
      generation: editGenerationRef.current,
    };
    if (intent.chapterId !== chapter.id) return;
    saveIntentRef.current = intent;
    saveInFlightRef.current = true;
    setSaveStatus("saving");
    try {
      const res = await api.content.saveChapterBody(
        intent.chapterId,
        {
          body: intent.body,
          expected_revision: intent.expectedRevision,
        },
        intent.idempotencyKey
      );
      if (
        res.chapter?.id !== intent.chapterId ||
        !isValidRevision(res.chapter.revision) ||
        normalizeLf(res.body) !== intent.body
      ) {
        throw new Error("Invalid save response");
      }
      revisionRef.current = res.chapter.revision;
      setCurrentRevision(res.chapter.revision);
      activeChapterRef.current = res.chapter;
      setActiveChapter(res.chapter);
      setChapters((prev) => prev.map((c) => (c.id === res.chapter.id ? res.chapter : c)));
      saveIntentRef.current = null;
      saveErrorRef.current = null;
      setSaveError(null);
      if (editGenerationRef.current === intent.generation) {
        dirtyRef.current = false;
        setSaveStatus("saved");
        const currentPrincipal = principalRef.current;
        if (
          isAuthenticatedRef.current &&
          currentPrincipal?.tenant_id &&
          currentPrincipal?.user_id
        ) {
          void deleteChapterRecoveryDrafts(
            getRecoveryRepo(),
            currentPrincipal.tenant_id,
            currentPrincipal.user_id,
            effectiveNovelId,
            intent.chapterId
          ).catch((err) => {
            reportSafeDiagnostic("creator.recovery_cleanup_failed", err);
          });
        }
        setRecoveryDraft((prev) =>
          prev?.snapshot.chapter_id === intent.chapterId ? null : prev
        );
        setRecoveryDiffOpen(false);
      } else {
        setSaveStatus("unsaved");
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        const delayMs = autoSaveDelayMsRef.current;
        if (delayMs > 0) {
          saveTimerRef.current = setTimeout(() => {
            if (!isComposingRef.current) void handleAutoSave(bodyTextRef.current);
          }, delayMs);
        }
      }
      const d = new Date();
      setLastSaveTime(
        `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`
      );
    } catch (err) {
      reportSafeDiagnostic("creator.body_save_failed", err);
      saveErrorRef.current = err;
      setSaveError(err);
      setSaveStatus("unsaved");
      if (isApiError(err)) {
        if (err.httpStatus === 409) {
          // 409 版本冲突：弹出三方核对弹窗，不自动丢弃本地修改
          setConflictModalOpen(true);
        } else if ([403, 404].includes(err.httpStatus)) {
          accessDeniedRef.current = true;
          setAccessDenied(true);
        }
      }
    } finally {
      saveInFlightRef.current = false;
    }
  }, [api, getRecoveryRepo, effectiveNovelId]);

  // Global Ctrl/Cmd + S and Zen Mode shortcuts when no modal or workbench is intercepting
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        conflictModalOpen ||
        confirmModalOpen ||
        complianceModalOpen ||
        exportOpen ||
        createChapterModalOpen ||
        recoveryDiffOpen ||
        diffModalOpen ||
        rollbackConfirmOpen ||
        (!isDesktop && workbenchOpen)
      ) {
        return;
      }
      if (isComposingRef.current || isImeComposing(event)) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setZenMode((prev) => !prev);
        return;
      }
      if (event.key === "Escape" && zenMode) {
        event.preventDefault();
        setZenMode(false);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleAutoSave(bodyTextRef.current);
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [
    conflictModalOpen,
    confirmModalOpen,
    complianceModalOpen,
    exportOpen,
    createChapterModalOpen,
    recoveryDiffOpen,
    diffModalOpen,
    rollbackConfirmOpen,
    isDesktop,
    workbenchOpen,
    zenMode,
    handleAutoSave,
  ]);

  // 409 冲突解决回调：采用服务器版本
  const handleUseServer = (serverBody: string, serverRevision: number) => {
    applyingServerBodyRef.current = true;
    try {
      setBodyText(serverBody);
    } finally {
      applyingServerBodyRef.current = false;
    }
    revisionRef.current = serverRevision;
    setCurrentRevision(serverRevision);
    dirtyRef.current = false;
    saveIntentRef.current = null;
    saveErrorRef.current = null;
    setSaveError(null);
    setSaveStatus("saved");
    setConflictModalOpen(false);
    const currentPrincipal = principalRef.current;
    const chapterId = activeChapterRef.current?.id;
    if (
      isAuthenticatedRef.current &&
      currentPrincipal?.tenant_id &&
      currentPrincipal?.user_id &&
      chapterId
    ) {
      void deleteChapterRecoveryDrafts(
        getRecoveryRepo(),
        currentPrincipal.tenant_id,
        currentPrincipal.user_id,
        effectiveNovelId,
        chapterId
      ).catch((err) => {
        reportSafeDiagnostic("creator.recovery_cleanup_failed", err);
      });
    }
    setRecoveryDraft(null);
    setRecoveryDiffOpen(false);
    toast.success("已采用服务器最新版本");
  };

  // 恢复本地离线草稿到编辑区
  const handleRestoreRecoveryDraft = () => {
    if (!recoveryDraft || !activeChapterRef.current) return;
    setBodyText(recoveryDraft.snapshot.draft);
    dirtyRef.current = true;
    editGenerationRef.current += 1;
    saveIntentRef.current = null;
    saveErrorRef.current = null;
    setSaveError(null);
    setSaveStatus("unsaved");
    setRecoveryDiffOpen(false);
    setRecoveryDraft(null);
    toast.success("已恢复本地离线草稿，请及时保存同步至云端");
  };

  // 忽略并清理当前章节本地离线草稿
  const handleDismissRecoveryDraft = async () => {
    const chapterId = activeChapterRef.current?.id ?? recoveryDraft?.snapshot.chapter_id;
    const currentPrincipal = principalRef.current;
    setClearingRecovery(true);
    try {
      if (
        isAuthenticatedRef.current &&
        currentPrincipal?.tenant_id &&
        currentPrincipal?.user_id &&
        chapterId
      ) {
        await deleteChapterRecoveryDrafts(
          getRecoveryRepo(),
          currentPrincipal.tenant_id,
          currentPrincipal.user_id,
          effectiveNovelId,
          chapterId
        );
      }
      setRecoveryDraft(null);
      setRecoveryDiffOpen(false);
      toast.info("已清理本地离线草稿");
    } catch (err) {
      reportSafeDiagnostic("creator.recovery_dismiss_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setClearingRecovery(false);
    }
  };

  // 409 冲突解决回调：以最新版本为基准覆盖保存本地草稿
  const handleOverwriteWithLocal = (serverRevision: number) => {
    revisionRef.current = serverRevision;
    setCurrentRevision(serverRevision);
    saveIntentRef.current = null;
    saveErrorRef.current = null;
    setSaveError(null);
    setConflictModalOpen(false);
    void handleAutoSave(bodyTextRef.current);
  };

  // 新建章节到后端
  const handleCreateChapter = async () => {
    if (
      !newChapterTitle.trim() ||
      !effectiveNovelId ||
      !chaptersLoaded ||
      loadError ||
      dirtyRef.current ||
      saveInFlightRef.current ||
      saveIntentRef.current
    ) {
      setSwitchBlocked(true);
      toast.warning(t("editor.switchBlocked"));
      return;
    }
    setCreatingChapter(true);
    setCreateChapterError(null);
    try {
      let volId = volumes[0]?.id;
      if (!volId) {
        const createdVol = await api.content.createVolume(effectiveNovelId, {
          title: "第一卷 正文卷",
          summary: "长篇主线第一卷",
        });
        setVolumes([createdVol]);
        volId = createdVol.id;
      }

      const createdChap = await api.content.createChapter(effectiveNovelId, {
        volume_id: volId,
        title: newChapterTitle.trim(),
      });

      if (!isValidRevision(createdChap.revision)) throw new Error("Invalid chapter revision");
      setChapters([...chapters, createdChap]);
      activeChapterRef.current = createdChap;
      setActiveChapter(createdChap);
      setNewChapterTitle("");
      setCreateChapterModalOpen(false);
      applyingServerBodyRef.current = true;
      try {
        setBodyText("");
      } finally {
        applyingServerBodyRef.current = false;
      }
      loadedChapterIdRef.current = createdChap.id;
      revisionRef.current = createdChap.revision;
      dirtyRef.current = false;
      setLoadedChapterId(createdChap.id);
      setCurrentRevision(createdChap.revision);
      setSaveError(null);
      saveErrorRef.current = null;
      setSaveStatus("saved");
      if (!isDesktop) setMobileTab("writing");
      toast.success(`已创建章节：${createdChap.title}`);
    } catch (err: unknown) {
      reportSafeDiagnostic("creator.create_chapter_failed", err);
      setCreateChapterError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingChapter(false);
    }
  };

  const openAgentWorkbench = (startOffset = 0, endOffset = 0) => {
    if (effectiveNovelId && !novel) {
      return;
    }
    if (activeChapterRef.current) {
      if (
        !isValidRevision(revisionRef.current) ||
        loadedChapterIdRef.current !== activeChapterRef.current.id
      ) {
        return;
      }
      if (
        dirtyRef.current ||
        saveInFlightRef.current ||
        saveIntentRef.current ||
        saveErrorRef.current
      ) {
        setSwitchBlocked(true);
        toast.warning(t("editor.switchBlocked"));
        return;
      }
      const source = normalizeLf(bodyTextRef.current);
      const codepoints = Array.from(source);
      const start = Math.max(0, Math.min(startOffset, codepoints.length));
      const end = Math.max(start, Math.min(endOffset, codepoints.length));
      const selection =
        end > start
          ? { text: codepoints.slice(start, end).join(""), startOffset: start, endOffset: end }
          : null;
      setWorkbenchSelection(selection);
    } else {
      setWorkbenchSelection(null);
    }
    setWorkbenchOpen(true);
    if (isDesktop) writeStoredWorkbenchOpen(true);
    if (!isDesktop) setMobileTab("ai");
  };

  const handleAgentAdopt = (
    artifact: ArtifactView,
    selection: { text: string; startOffset: number; endOffset: number } | null | undefined,
    sourceSnapshot: string,
    overrideDraftText?: string
  ) => {
    const incomingText = overrideDraftText ?? artifact.text_content;
    if (
      artifact.is_partial ||
      !incomingText ||
      artifact.target_resource_id !== activeChapterRef.current?.id
    ) {
      return;
    }
    const normalizedBody = normalizeLf(bodyTextRef.current);
    const codepoints = Array.from(normalizedBody);
    let next: string;
    if (selection) {
      if (codepoints.slice(selection.startOffset, selection.endOffset).join("") === selection.text) {
        if (artifact.source_revision !== revisionRef.current) return;
        next = [
          ...codepoints.slice(0, selection.startOffset),
          ...Array.from(incomingText),
          ...codepoints.slice(selection.endOffset),
        ].join("");
      } else {
        if (artifact.source_revision !== revisionRef.current || !selection.text) return;
        const firstIdx = normalizedBody.indexOf(selection.text);
        if (firstIdx < 0) return;
        const secondIdx = normalizedBody.indexOf(selection.text, firstIdx + selection.text.length);
        if (secondIdx >= 0) return;
        next =
          normalizedBody.slice(0, firstIdx) +
          incomingText +
          normalizedBody.slice(firstIdx + selection.text.length);
      }
    } else {
      if (normalizedBody !== sourceSnapshot || artifact.source_revision !== revisionRef.current) {
        return;
      }
      next = incomingText;
    }
    handleBodyChange(normalizeLf(next));
    if (!isDesktop) setMobileTab("writing");
    toast.success("已采纳工作台建议至本地草稿");
  };

  // Compliance suggestions are code-point anchored and still require author adoption.
  const handleAdoptComplianceSuggestion = (
    startOffset: number,
    endOffset: number,
    replacement: string
  ) => {
    const runes = Array.from(bodyText);
    if (startOffset < 0 || endOffset > runes.length || startOffset > endOffset) return;
    const newRunes = [
      ...runes.slice(0, startOffset),
      ...Array.from(replacement),
      ...runes.slice(endOffset),
    ];
    handleBodyChange(normalizeLf(newRunes.join("")));
  };

  const handleOpenWorkbench = (_selectedText: string, startUtf16: number, endUtf16: number) => {
    setSelectionPrompt(null);
    setSelectionTaskKind(null);
    const source = normalizeLf(bodyTextRef.current);
    const start = countCodePoints(source.slice(0, startUtf16));
    const end = countCodePoints(source.slice(0, endUtf16));
    openAgentWorkbench(start, end);
  };

  const handleSelectionAIAction = (
    action: SelectionAIAction,
    _selectedText: string,
    startUtf16: number,
    endUtf16: number
  ) => {
    const promptByAction: Record<SelectionAIAction, string> = {
      expand: "请对选中段落进行细化扩写，补足动作细节、感官描写与情绪张力，保持文风连贯。",
      polish: "请润色优化选中段落的文字表达、句式节奏与用词感染力，不改变核心剧情。",
      rewrite: "请保留核心事件与人设不变，对选中段落进行更具戏剧张力的改写。",
      check_consistency: "请对照本书已确认的世界观设定与事实账本，核查选中段落是否存在设定或人设矛盾。",
      extract_card: "请从选中段落中提炼关键角色状态、新伏笔或世界观设定，并整理建议卡片。",
    };
    const taskKindByAction: Record<SelectionAIAction, string> = {
      expand: "chapter_rewrite",
      polish: "chapter_rewrite",
      rewrite: "chapter_rewrite",
      check_consistency: "compliance_audit",
      extract_card: "chapter_rewrite",
    };
    setSelectionPrompt(promptByAction[action]);
    setSelectionTaskKind(taskKindByAction[action]);
    const source = normalizeLf(bodyTextRef.current);
    const start = countCodePoints(source.slice(0, startUtf16));
    const end = countCodePoints(source.slice(0, endUtf16));
    openAgentWorkbench(start, end);
  };

  const handleCommitInlineTitle = async () => {
    const chapter = activeChapterRef.current;
    const trimmed = inlineTitleValue.trim();
    if (!chapter || !trimmed || trimmed === chapter.title) {
      setInlineTitleEditing(false);
      return;
    }
    setInlineTitleEditing(false);
    try {
      const updated = await api.content.updateChapter(chapter.id, {
        expected_revision: chapter.revision,
        title: trimmed,
        outline_summary: chapter.outline_summary || "",
        chapter_summary: chapter.chapter_summary || "",
        story_time: chapter.story_time || "",
      });
      handleActiveChapterUpdated(updated);
      toast.success(`已重命名章节：${updated.title}`);
    } catch (err) {
      toast.error(safeErrorText(err, t));
    }
  };

  const handleRollbackVersion = async (versionId: string) => {
    const chapter = activeChapterRef.current;
    const expectedRevision = revisionRef.current ?? chapter?.revision;
    if (!chapter || !isValidRevision(expectedRevision) || !versionId || rollingBack) return;
    setRollingBack(true);
    try {
      const { chapter: updated, body } = await api.content.rollbackChapter(
        chapter.id,
        expectedRevision,
        versionId,
        crypto.randomUUID()
      );
      dirtyRef.current = false;
      saveIntentRef.current = null;
      saveErrorRef.current = null;
      setSaveError(null);
      revisionRef.current = updated.revision;
      setCurrentRevision(updated.revision);
      activeChapterRef.current = updated;
      setActiveChapter(updated);
      setChapters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      applyingServerBodyRef.current = true;
      try {
        setBodyText(body);
      } finally {
        applyingServerBodyRef.current = false;
      }
      setCenterSelection({ kind: "chapter" });
      await refreshChapterVersions(updated.id);
      toast.success(t("editor.rollbackSuccess"));
    } catch (err) {
      reportSafeDiagnostic("creator.rollback_chapter_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setRollingBack(false);
    }
  };

  const downloadDraft = () => {
    downloadEditorDraft(bodyText, activeChapterRef.current?.id || "draft");
  };

  if (accessDenied) {
    return (
      <div className="min-h-dvh bg-[var(--bg-canvas)] p-6 space-y-4" role="alert">
        <ErrorPresenter error={loadError ?? bodyLoadError ?? saveError} />
        <div className="flex flex-wrap items-center gap-2">
          {dirtyRef.current && <Button onClick={downloadDraft}>{t("editor.downloadDraft")}</Button>}
          <Button variant="outline" onClick={onBack}>
            {t("common.back")}
          </Button>
        </div>
      </div>
    );
  }

  const isDraftLocked = useCallback(
    () => Boolean(dirtyRef.current || saveInFlightRef.current || saveIntentRef.current),
    []
  );

  const handleActiveChapterUpdated = useCallback((updated: Chapter) => {
    activeChapterRef.current = updated;
    setActiveChapter(updated);
    if (isValidRevision(updated.revision)) {
      revisionRef.current = updated.revision;
      setCurrentRevision(updated.revision);
    }
  }, []);

  const handleActiveChapterDeleted = useCallback(
    (remaining: Chapter[]) => {
      if (remaining.length > 0) {
        selectChapter(remaining[0]);
      } else {
        bodyLoadTokenRef.current += 1;
        activeChapterRef.current = null;
        loadedChapterIdRef.current = null;
        revisionRef.current = null;
        dirtyRef.current = false;
        setActiveChapter(null);
        setLoadedChapterId(null);
        setCurrentRevision(null);
        applyingServerBodyRef.current = true;
        try {
          setBodyText("");
        } finally {
          applyingServerBodyRef.current = false;
        }
      }
    },
    []
  );

  const isChapterLoaded = Boolean(activeChapter && loadedChapterId === activeChapter.id);

  useEffect(() => {
    if (!activeChapter) {
      memoryChapterIdRef.current = null;
      setMemoryStoryTime("");
      setMemoryOutlineSummary("");
      setMemoryChapterSummary("");
      setMemoryDirty(false);
      setMemoryError(null);
      return;
    }
    const chapterChanged = memoryChapterIdRef.current !== activeChapter.id;
    if (chapterChanged || !memoryDirty) {
      memoryChapterIdRef.current = activeChapter.id;
      setMemoryStoryTime(activeChapter.story_time ?? "");
      setMemoryOutlineSummary(activeChapter.outline_summary ?? "");
      setMemoryChapterSummary(activeChapter.chapter_summary ?? "");
      setMemoryDirty(false);
      setMemoryError(null);
    }
  }, [
    activeChapter?.id,
    activeChapter?.revision,
    activeChapter?.story_time,
    activeChapter?.outline_summary,
    activeChapter?.chapter_summary,
    memoryDirty,
  ]);

  const refreshChapterVersions = useCallback(
    async (chapterId: string): Promise<ChapterVersionSummary[]> => {
      const token = ++versionsTokenRef.current;
      setVersionsLoading(true);
      try {
        const list = await api.content.listChapterVersions(chapterId, 20);
        if (token !== versionsTokenRef.current || activeChapterRef.current?.id !== chapterId) {
          return [];
        }
        setChapterVersions(list);
        return list;
      } catch (err) {
        if (token === versionsTokenRef.current) {
          reportSafeDiagnostic("creator.list_chapter_versions_failed", err);
        }
        return [];
      } finally {
        if (token === versionsTokenRef.current) {
          setVersionsLoading(false);
        }
      }
    },
    [api]
  );

  useEffect(() => {
    if (!activeChapter?.id || !isChapterLoaded) {
      setChapterVersions([]);
      return;
    }
    void refreshChapterVersions(activeChapter.id);
  }, [activeChapter?.id, isChapterLoaded, currentRevision, refreshChapterVersions]);

  const handleSaveMemory = async () => {
    const chapter = activeChapterRef.current;
    const expectedRevision = revisionRef.current ?? chapter?.revision;
    if (!chapter || !isValidRevision(expectedRevision) || savingMemory || saveStatus === "saving") return;
    setSavingMemory(true);
    setMemoryError(null);
    try {
      const updated = await api.content.updateChapter(
        chapter.id,
        {
          expected_revision: expectedRevision,
          title: chapter.title,
          outline_summary: memoryOutlineSummary,
          chapter_summary: memoryChapterSummary,
          story_time: memoryStoryTime,
        },
        crypto.randomUUID()
      );
      revisionRef.current = updated.revision;
      setCurrentRevision(updated.revision);
      activeChapterRef.current = updated;
      setActiveChapter(updated);
      setChapters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setMemoryDirty(false);
      toast.success(t("editor.memorySaved"));
    } catch (err) {
      reportSafeDiagnostic("creator.chapter_memory_save_failed", err);
      setMemoryError(err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingMemory(false);
    }
  };

  const handleOpenVersionDiff = useCallback(async () => {
    const chapter = activeChapterRef.current;
    if (!chapter) return;
    setDiffModalOpen(true);
    setDiffLoading(true);
    setDiffError(null);
    setDiffPreview(null);
    try {
      const latestList = await refreshChapterVersions(chapter.id);
      const versions = latestList.length >= 2 ? latestList : chapterVersions;
      if (versions.length < 2) {
        toast.info(t("editor.noPrevVersion"));
        setDiffModalOpen(false);
        return;
      }
      const toVersion = versions[0];
      const fromVersion = versions[1];
      const diff = await api.content.diffChapterVersions(chapter.id, fromVersion.id, toVersion.id);
      const leftBody = diff.hunks
        .filter((h) => h.kind === "equal" || h.kind === "delete")
        .map((h) => h.text)
        .join("");
      const rightBody = diff.hunks
        .filter((h) => h.kind === "equal" || h.kind === "insert")
        .map((h) => h.text)
        .join("");
      setDiffPreview({ fromVersion, toVersion, diff, leftBody, rightBody });
    } catch (err) {
      reportSafeDiagnostic("creator.diff_chapter_versions_failed", err);
      setDiffError(err);
    } finally {
      setDiffLoading(false);
    }
  }, [api, chapterVersions, refreshChapterVersions, t, toast]);

  const handleConfirmRollback = async () => {
    const chapter = activeChapterRef.current;
    const expectedRevision = revisionRef.current ?? chapter?.revision;
    const prevVersion = chapterVersions[1];
    if (!chapter || !isValidRevision(expectedRevision) || !prevVersion || rollingBack) return;
    setRollingBack(true);
    try {
      const { chapter: updated, body } = await api.content.rollbackChapter(
        chapter.id,
        expectedRevision,
        prevVersion.id,
        crypto.randomUUID()
      );
      dirtyRef.current = false;
      saveIntentRef.current = null;
      saveErrorRef.current = null;
      setSaveError(null);
      revisionRef.current = updated.revision;
      setCurrentRevision(updated.revision);
      activeChapterRef.current = updated;
      setActiveChapter(updated);
      setChapters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      applyingServerBodyRef.current = true;
      try {
        setBodyText(body);
      } finally {
        applyingServerBodyRef.current = false;
      }
      setRollbackConfirmOpen(false);
      setDiffModalOpen(false);
      await refreshChapterVersions(updated.id);
      toast.success(t("editor.rollbackSuccess"));
    } catch (err) {
      reportSafeDiagnostic("creator.rollback_chapter_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setRollingBack(false);
    }
  };

  const handleNovelBound = useCallback(
    (newNovelId: string) => {
      if (!newNovelId) return;
      setBoundNovelId(newNovelId);
      onNovelBound?.(newNovelId);
    },
    [onNovelBound]
  );

  const handleRefreshWorkspace = useCallback(() => {
    if (!effectiveNovelId) return;
    void loadNovelData(effectiveNovelId);
    setSidebarRefreshSeq((prev) => prev + 1);
    const current = activeChapterRef.current;
    if (current && !dirtyRef.current && !saveInFlightRef.current && !saveIntentRef.current) {
      void loadChapterBody(current.id);
      void refreshChapterVersions(current.id);
    }
  }, [effectiveNovelId, refreshChapterVersions]);

  const liveSyncCallbacksRef = useRef({
    loadNovelData,
    loadChapterBody,
    refreshChapterVersions,
    selectChapter,
    setSidebarRefreshSeq,
    toast,
  });
  liveSyncCallbacksRef.current = {
    loadNovelData,
    loadChapterBody,
    refreshChapterVersions,
    selectChapter,
    setSidebarRefreshSeq,
    toast,
  };

  useEffect(() => {
    return subscribeChange((change) => {
      if (change.novel_id && effectiveNovelId && change.novel_id !== effectiveNovelId) {
        return;
      }
      const rt = change.resource_type;
      const cbs = liveSyncCallbacksRef.current;
      if (rt === "chapter" && change.resource_id && change.resource_id === activeChapterRef.current?.id) {
        if (dirtyRef.current || saveInFlightRef.current || saveIntentRef.current) {
          setRemoteChapterUpdateBanner({
            title: change.title || activeChapterRef.current?.title || "",
            action: change.action,
          });
        } else if (change.action === "deleted") {
          cbs.toast.info("Agent 已删除当前章节，正在同步最新目录");
          void cbs.loadNovelData(effectiveNovelId);
        } else {
          setRemoteChapterUpdateBanner(null);
          void cbs.loadNovelData(effectiveNovelId);
          void cbs.loadChapterBody(change.resource_id);
          void cbs.refreshChapterVersions(change.resource_id);
          cbs.setSidebarRefreshSeq((prev) => prev + 1);
        }
        return;
      }

      if (rt === "novel" || rt === "volume" || rt === "chapter") {
        if (effectiveNovelId) {
          void cbs.loadNovelData(effectiveNovelId);
        }
        cbs.setSidebarRefreshSeq((prev) => prev + 1);
        if (rt === "chapter" && change.action !== "deleted") {
          const verb = change.action === "created" ? "新建" : change.action === "renamed" ? "重命名" : "更新";
          cbs.toast.info(`Agent 已${verb}章节${change.title ? `《${change.title}》` : ""}`);
        }
      }
      if (
        rt === "outline_node" ||
        rt === "outline_beat" ||
        rt === "outline_scene" ||
        rt === "outline_clue" ||
        rt === "character" ||
        rt === "lore" ||
        rt === "relation" ||
        rt === "worldview_fact" ||
        rt === "knowledge_doc" ||
        rt === "media_asset"
      ) {
        cbs.setSidebarRefreshSeq((prev) => prev + 1);
      }
    });
  }, [subscribeChange, effectiveNovelId]);

  const prevSyncAllRef = useRef(syncVersions.all);
  useEffect(() => {
    if (syncVersions.all === prevSyncAllRef.current) return;
    prevSyncAllRef.current = syncVersions.all;
    if (effectiveNovelId && document.visibilityState === "visible") {
      handleRefreshWorkspace();
    }
  }, [syncVersions.all, effectiveNovelId, handleRefreshWorkspace]);

  const handleNavigateSyncedResource = useCallback(
    (change: WorkspaceChangedPayload) => {
      if (!change) return;
      const rt = change.resource_type;
      if (rt === "chapter" && change.resource_id) {
        setActiveTab("catalog");
        const matched = chapters.find((c) => c.id === change.resource_id);
        if (matched) {
          selectChapter(matched);
          return;
        }
      }
      if (rt === "volume") {
        setActiveTab("catalog");
      } else if (rt.startsWith("outline")) {
        setActiveTab("outline");
        if (rt === "outline_node" && change.resource_id) {
          setCenterSelection({ kind: "outline_node", id: change.resource_id });
        } else if (rt === "outline_beat" && change.resource_id) {
          setCenterSelection({ kind: "outline_beat", id: change.resource_id });
        } else if (rt === "outline_scene" && change.resource_id) {
          setCenterSelection({ kind: "scene", id: change.resource_id });
        } else if (rt === "outline_clue" && change.resource_id) {
          setCenterSelection({ kind: "clue", id: change.resource_id });
        }
      } else if (rt === "character" || rt === "lore" || rt === "relation" || rt === "worldview_fact") {
        setActiveTab("settings");
        if (rt === "character" && change.resource_id) {
          setCenterSelection({ kind: "character", id: change.resource_id });
        } else if (rt === "lore" && change.resource_id) {
          setCenterSelection({ kind: "lore", id: change.resource_id });
        } else if (rt === "relation") {
          setCenterSelection({
            kind: "worldview_graph",
            focusRelationId: change.resource_id || undefined,
          });
        }
      } else if (rt === "knowledge_doc" || rt === "media_asset") {
        setActiveTab("docs");
        if (rt === "knowledge_doc" && change.resource_id) {
          setCenterSelection({ kind: "knowledge_doc", id: change.resource_id });
        } else if (rt === "media_asset" && change.resource_id) {
          setCenterSelection({ kind: "media_asset", id: change.resource_id });
        }
      }
      setSidebarOpen(true);
    },
    [chapters]
  );

  const hasPrevVersion = Boolean(activeChapter && isChapterLoaded && chapterVersions.length >= 2);
  const rollbackBlocked =
    !hasPrevVersion || dirtyRef.current || saveStatus === "saving" || rollingBack;

  const saveBlocked =
    !activeChapter ||
    !isChapterLoaded ||
    !!saveError ||
    bodyLoading ||
    saveStatus === "saving" ||
    saveStatus === "saved";

  const saveDisabledReason = !activeChapter
    ? "请先选择或创建章节"
    : !isChapterLoaded || bodyLoading
      ? t("editor.bodyUnavailable")
      : saveError
        ? "请先处理当前保存异常或版本冲突"
        : saveStatus === "saving"
          ? t("common.saving")
          : saveStatus === "saved"
            ? "当前正文已保存 (Ctrl/⌘ + S)"
            : undefined;

  const confirmBlocked =
    !activeChapter || !isChapterLoaded || dirtyRef.current || saveStatus !== "saved";

  const confirmDisabledReason = !activeChapter
    ? "请先选择章节"
    : !isChapterLoaded
      ? t("editor.bodyUnavailable")
      : dirtyRef.current || saveStatus !== "saved"
        ? "请先保存当前未提交的修改后再定稿入账"
        : undefined;

  const workbenchBlocked =
    Boolean(effectiveNovelId) &&
    (!novel || (Boolean(activeChapter) && (!isChapterLoaded || saveStatus !== "saved")));
  const workbenchDisabledReason =
    effectiveNovelId && !novel
      ? t("editor.loadingNovel")
      : activeChapter && !isChapterLoaded
        ? t("editor.bodyUnavailable")
        : activeChapter && saveStatus !== "saved"
          ? "请先保存正文后再打开任务工作台"
          : undefined;

  const complianceBlocked = !activeChapter || !isChapterLoaded;
  const complianceDisabledReason = !activeChapter
    ? t("editor.selectChapterFirst")
    : !isChapterLoaded
      ? t("editor.bodyUnavailable")
      : undefined;

  const desktopAgentVisible = isDesktop && workbenchOpen && !zenMode;
  const isAgentFullPage = desktopAgentVisible && workbenchPrefs.agentFullWidth;
  const isAgentCentered = desktopAgentVisible && !isAgentFullPage && workbenchPrefs.agentFirst;
  const agentLayoutPlacement: "right" | "center" | "full" = isAgentFullPage
    ? "full"
    : isAgentCentered
      ? "center"
      : "right";

  const showSidebarPanel = zenMode || isAgentFullPage ? false : isDesktop ? sidebarOpen : mobileTab === "chapters";
  const showMainWritingPanel = isAgentFullPage ? false : isDesktop || mobileTab === "writing" || mobileTab === "ai";

  return (
    <div className="h-[100dvh] w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none">
      <EditorTopBar
        novelTitle={novel?.title}
        hasNovel={Boolean(novel)}
        zenMode={zenMode}
        isChapterLoaded={isChapterLoaded}
        bodyLoading={bodyLoading}
        saveStatus={saveStatus}
        sidebarOpen={sidebarOpen}
        workbenchOpen={workbenchOpen}
        loadError={loadError}
        bodyLoadError={bodyLoadError}
        saveError={saveError}
        switchBlocked={switchBlocked}
        hasUnsavedDraft={Boolean(dirtyRef.current || saveIntentRef.current)}
        saveIntentActive={Boolean(saveIntentRef.current)}
        onBackClick={() => {
          if (dirtyRef.current || saveInFlightRef.current || saveIntentRef.current) {
            setSwitchBlocked(true);
            toast.warning(t("editor.switchBlocked"));
          } else {
            onBack();
          }
        }}
        onToggleSidebar={() => {
          if (isAgentFullPage) {
            updateWorkbenchPrefs({ agentFullWidth: false });
            setSidebarOpen(true);
            if (isDesktop && !isWideDesktop) setWorkbenchOpen(false);
            return;
          }
          setSidebarOpen((prev) => {
            const next = !prev;
            if (next && isDesktop && !isWideDesktop) {
              setWorkbenchOpen(false);
            }
            return next;
          });
        }}
        onToggleZenMode={() => setZenMode((prev) => !prev)}
        onOpenExport={() => setExportOpen(true)}
        onToggleWorkbench={() => {
          if (zenMode) {
            setZenMode(false);
            setWorkbenchOpen(true);
            if (isDesktop && !isWideDesktop) setSidebarOpen(false);
            writeStoredWorkbenchOpen(true);
            return;
          }
          setWorkbenchOpen((prev) => {
            const next = !prev;
            if (next && isDesktop && !isWideDesktop) {
              setSidebarOpen(false);
            }
            writeStoredWorkbenchOpen(next);
            return next;
          });
        }}
        onRetryLoadNovel={() => void loadNovelData()}
        onRetryLoadBody={() =>
          activeChapterRef.current && void loadChapterBody(activeChapterRef.current.id)
        }
        onRetrySave={() => void handleAutoSave(undefined, true)}
        onDownloadDraft={downloadDraft}
      />

      {/* 2. Workspace Body */}
      <div className="relative flex-1 flex overflow-hidden min-h-0">
        {/* Left Sidebar (Desktop Resizable + Mobile Chapters Tab) */}
        {showSidebarPanel && (
          <aside
            ref={sidebarRef}
            style={isDesktop ? { width: `${sidebarWidth}px` } : undefined}
            className={cn(
              "relative order-1 flex flex-col border-[var(--border-decorative)] bg-[var(--bg-surface)] shrink-0 min-h-0",
              isDesktop ? "border-r" : "w-full flex-1"
            )}
          >
            <EditorSidebar
              effectiveNovelId={effectiveNovelId}
              novel={novel}
              volumes={volumes}
              chapters={chapters}
              chaptersLoaded={chaptersLoaded}
              characters={characters}
              charactersLoaded={charactersLoaded}
              lore={lore}
              outlineNodes={outlineNodes}
              beats={beats}
              scenes={scenes}
              clues={clues}
              relations={relations}
              knowledgeDocs={knowledgeDocs}
              mediaAssets={mediaAssets}
              extraLoading={extraLoading}
              extraError={extraError}
              onReloadExtraDomains={() => void loadExtraDomains()}
              loadError={loadError}
              activeChapter={activeChapter}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              isDraftLocked={isDraftLocked}
              onSwitchBlocked={() => {
                setSwitchBlocked(true);
                toast.warning(t("editor.switchBlocked"));
              }}
              onSelectChapter={selectChapter}
              onNovelUpdated={setNovel}
              onNovelCreated={handleNovelBound}
              onVolumesChange={setVolumes}
              onChaptersChange={setChapters}
              onActiveChapterUpdated={handleActiveChapterUpdated}
              onActiveChapterDeleted={handleActiveChapterDeleted}
              onCharactersChange={setCharacters}
              onLoreChange={setLore}
              onNodesChange={setOutlineNodes}
              onBeatsChange={setBeats}
              onScenesChange={setScenes}
              onCluesChange={setClues}
              onRelationsChange={setRelations}
              onDocsChange={setKnowledgeDocs}
              onMediaChange={setMediaAssets}
              centerSelection={centerSelection}
              onSelectCenter={(sel) => {
                setCenterSelection(sel);
                if (sel.kind !== "chapter" && !isDesktop) setMobileTab("writing");
              }}
              onRequestRefreshAll={handleRefreshWorkspace}
            />

            {/* Desktop 6px Right-Edge Draggable Splitter */}
            {isDesktop && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="调整侧栏宽度（双击恢复默认）"
                aria-valuenow={sidebarWidth}
                aria-valuemin={MIN_SIDEBAR_WIDTH}
                aria-valuemax={MAX_SIDEBAR_WIDTH}
                tabIndex={0}
                title={`拖拽调整宽度 (${sidebarWidth}px) · 双击恢复默认 (${DEFAULT_SIDEBAR_WIDTH}px)`}
                onPointerDown={handleSidebarSplitterPointerDown}
                onDoubleClick={handleSidebarSplitterDoubleClick}
                onKeyDown={handleSidebarSplitterKeyDown}
                className="group absolute -right-[3px] top-0 bottom-0 z-20 flex w-[6px] cursor-col-resize items-center justify-center select-none focus-visible:outline-none"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-full w-[2px] transition-colors",
                    isResizingSidebar
                      ? "bg-[var(--action-primary)]"
                      : "bg-transparent group-hover:bg-[var(--action-primary)] group-focus-visible:bg-[var(--action-primary)]"
                  )}
                />
              </div>
            )}
          </aside>
        )}

        {/* Center Main Writing Area (moves to right column when agentFirst is enabled) */}
        {showMainWritingPanel && (
          <main
            ref={mainPaneRef}
            style={
              isAgentCentered
                ? {
                    width: `${Math.max(360, workbenchPrefs.sideWidth)}px`,
                    maxWidth: showSidebarPanel
                      ? `calc(100vw - ${sidebarWidth + 360}px)`
                      : "calc(100vw - 360px)",
                  }
                : undefined
            }
            className={cn(
              "relative min-w-0 flex flex-col overflow-hidden bg-[var(--bg-paper)]",
              isAgentCentered
                ? "order-3 shrink-0 border-l border-[var(--border-decorative)]"
                : "order-2 flex-1"
            )}
          >
            {isDesktop && isAgentCentered && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖拽调整智能助手与正文栏宽度（双击恢复默认）"
                aria-valuenow={workbenchPrefs.sideWidth}
                aria-valuemin={360}
                aria-valuemax={Math.max(960, workbenchPrefs.sideWidth)}
                tabIndex={0}
                title={`拖拽调整正文栏宽度 (${workbenchPrefs.sideWidth}px) · 双击恢复默认 (480px)`}
                onPointerDown={handleMainSplitterPointerDown}
                onDoubleClick={handleMainSplitterDoubleClick}
                onKeyDown={handleMainSplitterKeyDown}
                className="group absolute -left-[4px] top-0 bottom-0 z-30 flex w-[8px] cursor-col-resize items-center justify-center select-none focus-visible:outline-none"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-full w-[2px] transition-colors",
                    isResizingMainPane
                      ? "bg-[var(--action-primary)]"
                      : "bg-transparent group-hover:bg-[var(--action-primary)] group-focus-visible:bg-[var(--action-primary)]"
                  )}
                />
              </div>
            )}
            {((remoteChapterUpdateBanner && activeChapter) ||
              (recoveryDraft && isChapterLoaded && activeChapter?.id === recoveryDraft.snapshot.chapter_id)) && (
              <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 space-y-2">
                {/* Non-blocking Dirty-Editor Non-Overwrite Guard Banner */}
                {remoteChapterUpdateBanner && activeChapter && (
                  <StatusBanner
                    tone="warning"
                    action={
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            setRemoteChapterUpdateBanner(null);
                            setConflictModalOpen(true);
                          }}
                        >
                          查看对比并合并
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setRemoteChapterUpdateBanner(null)}
                        >
                          保留本地修改
                        </Button>
                      </div>
                    }
                  >
                    Agent 已更新章节「{remoteChapterUpdateBanner.title || activeChapter.title}」的云端版本，为防止覆盖您的未保存内容已保留本地草稿
                  </StatusBanner>
                )}

                {/* Offline IndexedDB Draft Recovery Banner */}
                {recoveryDraft && isChapterLoaded && activeChapter?.id === recoveryDraft.snapshot.chapter_id && (
                  <StatusBanner
                    tone="warning"
                    action={
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          onClick={() => setRecoveryDiffOpen(true)}
                        >
                          对比并恢复
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          loading={clearingRecovery}
                          onClick={() => void handleDismissRecoveryDraft()}
                        >
                          忽略并清理
                        </Button>
                      </div>
                    }
                  >
                    检测到未同步的本地离线草稿，保存于 {formatRecoveryHHMM(recoveryDraft.snapshot.saved_at)}
                  </StatusBanner>
                )}
              </div>
            )}

            {/* Top Reusable Workspace Document Tabs */}
            {novel && !accessDenied && !zenMode && (
              <div className="shrink-0 px-3 sm:px-6 pt-3">
                <WritingProgress key={novel.id} novel={novel} onChanged={setNovel} />
              </div>
            )}
            {!zenMode && effectiveNovelId ? (() => {
              const tabItems: CenterWorkspaceTabMeta[] = [];
              for (const tabSel of centerTabs) {
                const key = getCenterSelectionKey(tabSel);
                let label = "";
                if (tabSel.kind === "chapter") {
                  label = activeChapter?.title || t("workspaceTabs.chapterFallback");
                } else if (tabSel.kind === "versions") {
                  label = t("workspaceTabs.versions");
                } else if (tabSel.kind === "book") {
                  label = novel?.title || t("workspaceTabs.book");
                } else if (tabSel.kind === "worldview_graph") {
                  label = t("workspaceTabs.worldviewGraph");
                } else if (tabSel.kind === "pacing_analysis") {
                  label = t("workspaceTabs.pacingAnalysis");
                } else if (tabSel.kind === "inspiration") {
                  label = t("workspaceTabs.inspiration");
                } else if (tabSel.kind === "character") {
                  const found = characters.find((c) => c.id === tabSel.id);
                  if (!found) continue;
                  label = found.name;
                } else if (tabSel.kind === "lore") {
                  const found = lore.find((l) => l.id === tabSel.id);
                  if (!found) continue;
                  label = found.title;
                } else if (tabSel.kind === "relation") {
                  const found = relations.find((r) => r.id === tabSel.id);
                  if (!found) continue;
                  label = found.predicate || "关系详情";
                } else if (tabSel.kind === "outline_node") {
                  const found = outlineNodes.find((n) => n.id === tabSel.id);
                  if (!found) continue;
                  label = found.title;
                } else if (tabSel.kind === "outline_beat") {
                  const found = beats.find((b) => b.id === tabSel.id);
                  if (!found) continue;
                  label = found.title || "节奏节拍";
                } else if (tabSel.kind === "scene") {
                  const found = scenes.find((s) => s.id === tabSel.id);
                  if (!found) continue;
                  label = found.title;
                } else if (tabSel.kind === "clue") {
                  const found = clues.find((c) => c.id === tabSel.id);
                  if (!found) continue;
                  label = found.title;
                } else if (tabSel.kind === "knowledge_doc") {
                  const found = knowledgeDocs.find((d) => d.id === tabSel.id);
                  if (!found) continue;
                  label = found.title;
                } else if (tabSel.kind === "media_asset") {
                  const found = mediaAssets.find((m) => m.id === tabSel.id);
                  if (!found) continue;
                  label = found.prompt?.slice(0, 18) || "视觉素材";
                }
                tabItems.push({
                  key,
                  selection: tabSel,
                  label,
                  closable: tabSel.kind !== "chapter",
                  dirty: tabSel.kind === "chapter" && (saveStatus === "unsaved" || saveStatus === "saving"),
                });
              }
              return (
                <CenterWorkspaceTabBar
                  tabs={tabItems}
                  activeKey={getCenterSelectionKey(centerSelection)}
                  onSelect={(sel) => setCenterSelection(sel)}
                  onClose={handleCloseCenterTab}
                  quickActions={
                    !workbenchOpen ? (
                      <button
                        type="button"
                        onClick={() => openAgentWorkbench()}
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--action-primary)]/40 hover:text-[var(--action-primary)] cursor-pointer"
                      >
                        <Bot className="h-3 w-3" aria-hidden="true" />
                        <span>AI 工作台</span>
                      </button>
                    ) : null
                  }
                />
              );
            })() : null}

            {/* Full-Bleed Center Content: Version Timeline / Domain Cards OR Prose Editor */}
            <div className="flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden">
              {centerSelection.kind === "inspiration" ? (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)]">
                  <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <Sparkles className="w-4 h-4 text-[var(--action-primary)] shrink-0" aria-hidden="true" />
                      <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                        灵感拆书
                      </span>
                    </div>
                    {effectiveNovelId ? (
                      <Button size="sm" variant="ghost" onClick={() => setCenterSelection({ kind: "chapter" })}>
                        返回正文编辑
                      </Button>
                    ) : null}
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto">
                    <Suspense
                      fallback={
                        <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                          {t("common.loading")}
                        </div>
                      }
                    >
                      <InspirationPanel novelId={effectiveNovelId || undefined} />
                    </Suspense>
                  </div>
                </div>
              ) : centerSelection.kind === "pacing_analysis" && effectiveNovelId ? (
                <Suspense
                  fallback={
                    <div className="flex-1 flex items-center justify-center text-xs text-[var(--text-muted)]">
                      {t("common.loading")}
                    </div>
                  }
                >
                  <PacingAnalysisPanel
                    novelId={effectiveNovelId}
                    onBackToEditor={() => setCenterSelection({ kind: "chapter" })}
                  />
                </Suspense>
              ) : centerSelection.kind === "versions" && activeChapter ? (
                <ChapterVersionPanel
                  chapterId={activeChapter.id}
                  chapterTitle={activeChapter.title}
                  currentBody={bodyText}
                  currentRevision={currentRevision ?? activeChapter.revision}
                  versions={chapterVersions}
                  rollingBack={rollingBack}
                  disabledRollback={dirtyRef.current || saveStatus === "saving"}
                  onRollbackVersion={(versionId) => void handleRollbackVersion(versionId)}
                  onBackToEditor={() => setCenterSelection({ kind: "chapter" })}
                />
              ) : centerSelection.kind === "worldview_graph" && effectiveNovelId ? (
                <WorldviewGraphPanel
                  novelId={effectiveNovelId}
                  novelTitle={novel?.title}
                  characters={characters}
                  lore={lore}
                  relations={relations}
                  scenes={scenes}
                  mediaAssets={mediaAssets}
                  focusNodeId={centerSelection.focusNodeId}
                  focusRelationId={centerSelection.focusRelationId}
                  onCharacterUpdated={(updated) => {
                    setCharacters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
                  }}
                  onLoreUpdated={(updated) => {
                    setLore((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
                  }}
                  onRelationCreated={(created) => {
                    setRelations((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
                  }}
                  onMediaGenerated={() => void loadExtraDomains()}
                  onSelectCenter={setCenterSelection}
                />
              ) : centerSelection.kind === "character" && selectedCharacter && effectiveNovelId ? (
                <CharacterCardPanel
                  novelId={effectiveNovelId}
                  character={selectedCharacter}
                  allCharacters={characters}
                  allLore={lore}
                  relations={relations}
                  mediaAssets={mediaAssets}
                  activeChapterTitle={activeChapter?.title}
                  onBackToEditor={() => setCenterSelection({ kind: "chapter" })}
                  onCharacterUpdated={(updated) => {
                    setCharacters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
                  }}
                  onRelationCreated={(created) => {
                    setRelations((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
                  }}
                  onCollaborateCharacter={(char, missingLabels) => {
                    const missingNote =
                      missingLabels.length > 0
                        ? `当前尚未完善维度：${missingLabels.join("、")}。`
                        : "当前基础维度已齐全，重点打磨人物张力与言行一致性。";
                    setSelectionPrompt(
                      `请结合当前作品既有剧情、人物关系网与章节上下文，协同优化角色「${char.name}」的立体档案设定。${missingNote}请提出具体改进建议，并可直接调用世界观工具将优化后的说话风格、隐藏秘密、核心动机与成长弧光写回该角色卡。`
                    );
                    setSelectionTaskKind("worldview_suggest");
                    setSelectionDefinitionKey("worldview_archivist");
                    openAgentWorkbench();
                  }}
                  onMediaGenerated={() => void loadExtraDomains()}
                  onSelectCenter={setCenterSelection}
                />
              ) : (centerSelection.kind === "book" ||
                  (centerSelection.kind === "lore" && selectedLore) ||
                  (centerSelection.kind === "relation" && selectedRelation)) &&
                effectiveNovelId ? (
                <WorldviewDetailPanel
                  mode={
                    centerSelection.kind === "book"
                      ? "book"
                      : centerSelection.kind === "lore"
                        ? "lore"
                        : "relation"
                  }
                  novelId={effectiveNovelId}
                  novel={novel}
                  loreItem={selectedLore}
                  relationItem={selectedRelation}
                  characters={characters}
                  chapters={chapters}
                  allLore={lore}
                  relations={relations}
                  mediaAssets={mediaAssets}
                  activeChapterTitle={activeChapter?.title}
                  onBackToEditor={() => setCenterSelection({ kind: "chapter" })}
                  onNovelUpdated={setNovel}
                  onLoreUpdated={(updated) => {
                    setLore((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
                  }}
                  onRelationUpdated={(updated) => {
                    setRelations((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
                  }}
                  onCollaborateWorldview={(ctx) => {
                    setSelectionPrompt(ctx.prompt);
                    setSelectionTaskKind("worldview_suggest");
                    setSelectionDefinitionKey("worldview_archivist");
                    openAgentWorkbench();
                  }}
                  onMediaGenerated={() => void loadExtraDomains()}
                  onSelectCenter={setCenterSelection}
                />
              ) : ((centerSelection.kind === "outline_node" && selectedOutlineNode) ||
                  (centerSelection.kind === "outline_beat" && selectedOutlineBeat) ||
                  (centerSelection.kind === "scene" && selectedScene) ||
                  (centerSelection.kind === "clue" && selectedClue)) &&
                effectiveNovelId ? (
                <OutlineDetailPanel
                  mode={
                    centerSelection.kind === "outline_node"
                      ? "outline_node"
                      : centerSelection.kind === "outline_beat"
                        ? "outline_beat"
                        : centerSelection.kind === "scene"
                          ? "scene"
                          : "clue"
                  }
                  node={selectedOutlineNode}
                  beat={selectedOutlineBeat}
                  scene={selectedScene}
                  clue={selectedClue}
                  nodes={outlineNodes}
                  beats={beats}
                  scenes={scenes}
                  chapters={chapters}
                  characters={characters}
                  lore={lore}
                  activeChapterTitle={activeChapter?.title}
                  onBackToEditor={() => setCenterSelection({ kind: "chapter" })}
                  onOpenChapter={(chap) => selectChapter(chap)}
                  onNodeUpdated={(updated) => {
                    setOutlineNodes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
                  }}
                  onBeatUpdated={(updated) => {
                    setBeats((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
                  }}
                  onSceneUpdated={(updated) => {
                    setScenes((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                  }}
                  onClueUpdated={(updated) => {
                    setClues((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
                  }}
                  onCollaborateOutline={(ctx) => {
                    setSelectionPrompt(ctx.prompt);
                    setSelectionTaskKind("outline_suggest");
                    setSelectionDefinitionKey("outline_architect");
                    openAgentWorkbench();
                  }}
                  onSelectCenter={setCenterSelection}
                />
              ) : ((centerSelection.kind === "knowledge_doc" && selectedKnowledgeDoc) ||
                  (centerSelection.kind === "media_asset" && selectedMediaAsset)) &&
                effectiveNovelId ? (
                <DocsDetailPanel
                  mode={centerSelection.kind === "knowledge_doc" ? "knowledge_doc" : "media_asset"}
                  doc={selectedKnowledgeDoc}
                  media={selectedMediaAsset}
                  activeChapterTitle={activeChapter?.title}
                  onBackToEditor={() => setCenterSelection({ kind: "chapter" })}
                  onDocUpdated={(updated) => {
                    setKnowledgeDocs((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
                  }}
                />
              ) : !effectiveNovelId ? (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[var(--text-muted)] space-y-3">
                  <Sparkles className="w-8 h-8 mx-auto text-[var(--action-primary)]" />
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    {t("home.startWorkspaceRun")}
                  </p>
                  <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
                    {t("agentWorkbench.description")}
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Bot className="w-3.5 h-3.5" />}
                    onClick={() => openAgentWorkbench()}
                  >
                    {t("agentWorkbench.open")}
                  </Button>
                </div>
              ) : !chaptersLoaded ? (
                <div className="flex-1 flex items-center justify-center p-8 text-center text-sm text-[var(--text-muted)]" role="status">
                  {loadError != null ? t("editor.loadFailed") : t("common.loading")}
                </div>
              ) : chapters.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[var(--text-muted)] space-y-3">
                  <FileText className="w-8 h-8 mx-auto text-[var(--text-muted)]/60" />
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    当前作品暂无章节正文
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    点击下方按钮在数据库中创建第一章
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Plus className="w-3.5 h-3.5" />}
                    disabled={loadError != null || dirtyRef.current || saveInFlightRef.current}
                    onClick={() => {
                      setCreateChapterError(null);
                      setCreateChapterModalOpen(true);
                    }}
                  >
                    新建第一章
                  </Button>
                </div>
              ) : isChapterLoaded ? (
                <>
                  {activeChapter && (
                    <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-5 sm:px-7 py-2.5 bg-[var(--bg-paper)]">
                      {inlineTitleEditing ? (
                        <input
                          type="text"
                          autoFocus
                          value={inlineTitleValue}
                          onChange={(e) => setInlineTitleValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || isImeComposing(e)) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleCommitInlineTitle();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setInlineTitleEditing(false);
                            }
                          }}
                          onBlur={() => void handleCommitInlineTitle()}
                          aria-label="编辑当前章节标题"
                          className="flex-1 min-w-[200px] rounded-lg border border-[var(--action-primary)] bg-[var(--bg-canvas)] px-2.5 py-1 text-base font-bold text-[var(--text-primary)] outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onDoubleClick={() => {
                            setInlineTitleValue(activeChapter.title);
                            setInlineTitleEditing(true);
                          }}
                          onClick={() => {
                            setInlineTitleValue(activeChapter.title);
                            setInlineTitleEditing(true);
                          }}
                          title="点击修改章节标题"
                          className="group inline-flex items-center gap-2 text-left text-base font-bold text-[var(--text-primary)] hover:text-[var(--action-primary)] transition-colors cursor-pointer"
                        >
                          <span>{activeChapter.title}</span>
                          <Edit3 className="w-3.5 h-3.5 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
                        </button>
                      )}
                      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                        <span
                          className="text-xs font-mono tabular-nums text-[var(--text-muted)]"
                          title={
                            lastSaveTime
                              ? `${t("editor.savedAt", lastSaveTime)} · 单章限制 ${chapterMinWords.toLocaleString()}–${chapterMaxWords.toLocaleString()} 字`
                              : `单章限制 ${chapterMinWords.toLocaleString()}–${chapterMaxWords.toLocaleString()} 字`
                          }
                        >
                          {wordCount.toLocaleString()} / {chapterTargetWords.toLocaleString()}{" "}
                          {t("common.words")}
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10.5px] font-semibold tabular-nums",
                            wordCountStatus === "under"
                              ? "bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
                              : wordCountStatus === "over"
                                ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                                : "bg-[var(--status-success-bg)] text-[var(--status-success)]"
                          )}
                        >
                          {wordCountStatus === "under"
                            ? `不足 ${chapterMinWords.toLocaleString()}`
                            : wordCountStatus === "over"
                              ? `超出 ${chapterMaxWords.toLocaleString()}`
                              : "字数达标"}
                        </span>
                        {wordCountStatus === "under" && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectionPrompt(
                                `当前章节《${activeChapter.title}》仅有 ${wordCount} 字，未达到单章最低字数限制（${chapterMinWords} 字，推荐目标 ${chapterTargetWords} 字，上限 ${chapterMaxWords} 字）。请严格承接既有章纲、人设与现有段落，充分展开场景细节、人物对话、微动作与心理刻画，将本章扩写为 ${chapterTargetWords} 字左右的完整正文并落库保存。`
                              );
                              setSelectionTaskKind("chapter_rewrite");
                              openAgentWorkbench(0, countCodePoints(normalizeLf(bodyTextRef.current)));
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--action-primary)]/30 bg-[var(--action-primary)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--action-primary)] transition-colors hover:bg-[var(--action-primary)]/18 cursor-pointer"
                            title="由长篇正文主笔按当前作品字数规范自动扩写达标"
                          >
                            <Sparkles className="w-3 h-3" aria-hidden="true" />
                            <span>AI 扩写</span>
                          </button>
                        )}
                        <span className="h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          icon={<History className="w-3.5 h-3.5" />}
                          onClick={() => {
                            if (activeChapter) void refreshChapterVersions(activeChapter.id);
                            setCenterSelection({ kind: "versions" });
                          }}
                        >
                          版本时间轴
                          {chapterVersions.length > 0 ? ` (${chapterVersions.length})` : ""}
                        </Button>
                      </div>
                    </div>
                  )}
                  <PlainTextEditor
                    value={bodyText}
                    onChange={handleBodyChange}
                    onSave={() => void handleAutoSave(bodyText)}
                    onOpenWorkbench={handleOpenWorkbench}
                    onSelectionAction={handleSelectionAIAction}
                    fontSize={parseFloat(workbenchPrefs.editorSize) || fontSize}
                    lineHeight={parseFloat(workbenchPrefs.editorLineHeight) || 1.9}
                    fontFamily={EDITOR_FONT_STACKS[workbenchPrefs.editorFontFamily]}
                    letterSpacing={workbenchPrefs.editorLetterSpacing}
                    maxWidth={workbenchPrefs.editorMaxWidth}
                    textIndent={workbenchPrefs.editorIndent}
                    typewriterMode={workbenchPrefs.editorTypewriterMode}
                    showSelectionBar={workbenchPrefs.editorShowSelectionBar}
                    disabled={bodyLoading}
                  />
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center p-8 text-center text-sm text-[var(--text-muted)]" role="status">
                  {bodyLoading ? t("editor.bodyLoading") : t("editor.bodyUnavailable")}
                </div>
              )}
            </div>
          </main>
        )}

        <AgentWorkbench
          open={isDesktop ? workbenchOpen && !zenMode : workbenchOpen}
          layoutPlacement={agentLayoutPlacement}
          isFullWidth={workbenchPrefs.agentFullWidth}
          onToggleFullWidth={() =>
            updateWorkbenchPrefs({ agentFullWidth: !workbenchPrefs.agentFullWidth })
          }
          novelId={effectiveNovelId}
          novelRevision={novel?.revision ?? null}
          chapterId={activeChapter?.id || ""}
          chapterRevision={currentRevision}
          chapterText={bodyText}
          models={availableModels}
          modelsLoaded={modelsLoaded}
          modelsError={modelsError}
          selectedModelId={workbenchPrefs.modelId}
          initialAgentRole={initialAgentRole}
          initialApprovalMode={initialApprovalMode}
          initialDefinitionId={initialAgentLaunch?.definitionId}
          initialDefinitionKey={selectionDefinitionKey ?? undefined}
          initialWorkflowId={initialAgentLaunch?.workflowId}
          initialInstruction={selectionPrompt ?? initialAgentLaunch?.instruction}
          initialTaskKind={selectionTaskKind ?? undefined}
          autoStart={initialAgentLaunch?.autoStart}
          initialSelection={workbenchSelection}
          activeChapterTitle={activeChapter?.title}
          characters={characters}
          openCluesCount={clues.filter((c) => c.status !== "resolved").length}
          onClearSelection={() => setWorkbenchSelection(null)}
          onConsumeLaunch={() => {
            setSelectionPrompt(null);
            setSelectionTaskKind(null);
            setSelectionDefinitionKey(null);
            onConsumeAgentLaunch?.();
          }}
          onNovelBound={handleNovelBound}
          onRefreshWorkspace={handleRefreshWorkspace}
          onChapterRolledBack={(updated, body) => {
            setChapters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            if (activeChapterRef.current?.id === updated.id) {
              dirtyRef.current = false;
              saveIntentRef.current = null;
              saveErrorRef.current = null;
              setSaveError(null);
              revisionRef.current = updated.revision;
              setCurrentRevision(updated.revision);
              activeChapterRef.current = updated;
              setActiveChapter(updated);
              applyingServerBodyRef.current = true;
              try {
                setBodyText(body);
              } finally {
                applyingServerBodyRef.current = false;
              }
              void refreshChapterVersions(updated.id);
            }
          }}
          onNavigateSyncedResource={handleNavigateSyncedResource}
          onClose={() => {
            setWorkbenchOpen(false);
            if (isDesktop) writeStoredWorkbenchOpen(false);
            const url = new URL(window.location.href);
            if (url.searchParams.has("agentOpen") || url.searchParams.has("agentRole")) {
              url.searchParams.delete("agentOpen");
              url.searchParams.delete("agentRole");
              window.history.replaceState(window.history.state, "", url);
            }
            if (!isDesktop && mobileTab === "ai") setMobileTab("writing");
          }}
          onPendingChange={setAgentInteractionPending}
          onAdopt={handleAgentAdopt}
        />
      </div>

      {/* 3. Desktop Bottom Status Bar */}
      <footer className="hidden md:flex h-8 border-t border-[var(--border-decorative)] px-4 items-center justify-between text-xs text-[var(--text-muted)] shrink-0 bg-[var(--bg-surface)]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-medium text-[var(--text-primary)] truncate tabular-nums">
            {activeChapter?.title || "暂无章节"} ·{" "}
            {isChapterLoaded
              ? `${wordCount.toLocaleString()} / ${chapterTargetWords.toLocaleString()} 字`
              : "— 字"}
          </span>
        </div>
      </footer>

      {/* Mobile (<768px / <640px) 3-Tab Bottom Switcher Dock */}
      <nav
        aria-label="移动端工作区切换"
        className="md:hidden shrink-0 border-t border-[var(--border-decorative)] bg-[var(--bg-surface)]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-3 gap-1 px-2 py-1.5">
          <button
            type="button"
            onClick={() => {
              setWorkbenchOpen(false);
              setMobileTab("chapters");
            }}
            className={cn(
              "min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors cursor-pointer",
              mobileTab === "chapters" && !workbenchOpen
                ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            )}
          >
            <BookOpen className="w-4 h-4" aria-hidden="true" />
            <span>章节</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setWorkbenchOpen(false);
              setMobileTab("writing");
            }}
            className={cn(
              "min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors cursor-pointer",
              mobileTab === "writing" && !workbenchOpen
                ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            )}
          >
            <Edit3 className="w-4 h-4" aria-hidden="true" />
            <span>写作</span>
          </button>

          <button
            type="button"
            aria-label={t("agentWorkbench.open")}
            onClick={() => {
              if (workbenchBlocked) {
                toast.info(workbenchDisabledReason || t("editor.loadingNovel"));
                return;
              }
              openAgentWorkbench();
            }}
            className={cn(
              "min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors cursor-pointer",
              workbenchOpen || mobileTab === "ai"
                ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            )}
          >
            <Bot className="w-4 h-4" aria-hidden="true" />
            <span>AI 工作台</span>
          </button>
        </div>
      </nav>

      <EditorSecondaryModals
        api={api}
        effectiveNovelId={effectiveNovelId}
        activeChapter={activeChapter}
        currentRevision={currentRevision || 1}
        bodyText={bodyText}
        availableModels={availableModels}
        createChapterModalOpen={createChapterModalOpen}
        creatingChapter={creatingChapter}
        newChapterTitle={newChapterTitle}
        createChapterError={createChapterError}
        onChangeNewChapterTitle={setNewChapterTitle}
        onCloseCreateChapter={() => setCreateChapterModalOpen(false)}
        onCreateChapter={handleCreateChapter}
        conflictModalOpen={conflictModalOpen}
        onCloseConflictModal={() => setConflictModalOpen(false)}
        onUseServer={handleUseServer}
        onOverwriteWithLocal={handleOverwriteWithLocal}
        recoveryDraft={recoveryDraft}
        recoveryDiffOpen={recoveryDiffOpen}
        clearingRecovery={clearingRecovery}
        onCloseRecoveryDiff={() => setRecoveryDiffOpen(false)}
        onDismissRecoveryDraft={handleDismissRecoveryDraft}
        onRestoreRecoveryDraft={handleRestoreRecoveryDraft}
        confirmModalOpen={confirmModalOpen}
        onCloseConfirmModal={() => setConfirmModalOpen(false)}
        onChapterConfirmSuccess={(confirmation) => {
          const updated = confirmation.chapter;
          revisionRef.current = updated.revision;
          setCurrentRevision(updated.revision);
          setActiveChapter(updated);
          activeChapterRef.current = updated;
          setChapters(chapters.map((c) => (c.id === updated.id ? updated : c)));
          void loadNovelData(effectiveNovelId);
        }}
        diffModalOpen={diffModalOpen}
        diffLoading={diffLoading}
        diffError={diffError}
        diffPreview={diffPreview}
        rollbackBlocked={rollbackBlocked}
        onCloseDiffModal={() => setDiffModalOpen(false)}
        onRetryDiff={() => void handleOpenVersionDiff()}
        onOpenRollbackConfirm={() => setRollbackConfirmOpen(true)}
        rollbackConfirmOpen={rollbackConfirmOpen}
        rollingBack={rollingBack}
        onCloseRollbackConfirm={() => setRollbackConfirmOpen(false)}
        onConfirmRollback={handleConfirmRollback}
        agentModelSettingsOpen={agentModelSettingsOpen}
        onCloseAgentModelSettings={() => setAgentModelSettingsOpen(false)}
        exportOpen={exportOpen}
        onCloseExport={() => setExportOpen(false)}
        complianceModalOpen={complianceModalOpen}
        onCloseComplianceModal={() => setComplianceModalOpen(false)}
        onAdoptComplianceSuggestion={handleAdoptComplianceSuggestion}
      />

      <CreatorCommandPalette
        actions={[
          {
            id: "cmd-save",
            group: "写作",
            label: "保存当前章节正文",
            hint: "Ctrl/Cmd+S",
            icon: <CloudUpload className="w-3.5 h-3.5" />,
            onSelect: () => void handleAutoSave(bodyTextRef.current),
          },
          {
            id: "cmd-zen",
            group: "视图",
            label: zenMode ? "退出专注模式" : "进入专注模式",
            hint: "Ctrl+Shift+Z",
            icon: <Maximize2 className="w-3.5 h-3.5" />,
            onSelect: () => setZenMode((prev) => !prev),
          },
          {
            id: "cmd-theme",
            group: "外观",
            label: themeMode === "dark" ? "切换为浅色主题" : "切换为深色主题",
            icon: <Sparkles className="w-3.5 h-3.5" />,
            onSelect: () => setThemeMode(themeMode === "dark" ? "light" : "dark"),
          },
          {
            id: "cmd-workbench",
            group: "智能体",
            label: workbenchOpen ? "收起 Agent 作战室" : "打开 Agent 作战室",
            icon: <Bot className="w-3.5 h-3.5" />,
            onSelect: () => {
              if (workbenchOpen) {
                setWorkbenchOpen(false);
                if (isDesktop) writeStoredWorkbenchOpen(false);
              } else {
                openAgentWorkbench();
              }
            },
          },
          {
            id: "cmd-versions",
            group: "版本",
            label: "打开章节版本时间轴",
            icon: <History className="w-3.5 h-3.5" />,
            onSelect: () => {
              if (activeChapter) void refreshChapterVersions(activeChapter.id);
              setCenterSelection({ kind: "versions" });
            },
          },
          {
            id: "cmd-tab-catalog",
            group: "侧栏",
            label: "切换到目录树",
            icon: <BookOpen className="w-3.5 h-3.5" />,
            onSelect: () => {
              setSidebarOpen(true);
              setActiveTab("catalog");
            },
          },
          {
            id: "cmd-tab-outline",
            group: "侧栏",
            label: "切换到章纲伏笔",
            icon: <FileText className="w-3.5 h-3.5" />,
            onSelect: () => {
              setSidebarOpen(true);
              setActiveTab("outline");
            },
          },
          {
            id: "cmd-tab-settings",
            group: "侧栏",
            label: "切换到设定图谱",
            icon: <Sparkles className="w-3.5 h-3.5" />,
            onSelect: () => {
              setSidebarOpen(true);
              setActiveTab("settings");
            },
          },
          {
            id: "cmd-worldview-graph",
            group: "图谱",
            label: "打开全书关系图谱",
            icon: <Sparkles className="w-3.5 h-3.5" />,
            onSelect: () => setCenterSelection({ kind: "worldview_graph" }),
          },
          {
            id: "cmd-tab-docs",
            group: "侧栏",
            label: "切换到知识库与插画",
            icon: <FileText className="w-3.5 h-3.5" />,
            onSelect: () => {
              setSidebarOpen(true);
              setActiveTab("docs");
            },
          },
          ...(effectiveNovelId
            ? [
                {
                  id: "cmd-pacing",
                  group: "分析",
                  label: "打开节奏张力分析",
                  icon: <Activity className="w-3.5 h-3.5" />,
                  onSelect: () => {
                    setSidebarOpen(true);
                    setActiveTab("outline");
                    setCenterSelection({ kind: "pacing_analysis" });
                  },
                },
              ]
            : []),
          {
            id: "cmd-inspiration",
            group: "灵感",
            label: "打开灵感拆书",
            icon: <Sparkles className="w-3.5 h-3.5" />,
            onSelect: () => {
              setSidebarOpen(true);
              setActiveTab("docs");
              setCenterSelection({ kind: "inspiration" });
            },
          },
          {
            id: "cmd-settings",
            group: "配置",
            label: "打开偏好与模型设置",
            icon: <Sparkles className="w-3.5 h-3.5" />,
            onSelect: () => setAgentModelSettingsOpen(true),
          },
          {
            id: "cmd-home",
            group: "导航",
            label: "返回作品书架",
            icon: <ArrowLeft className="w-3.5 h-3.5" />,
            onSelect: onBack,
          },
          ...chapters.slice(0, 40).map<CommandPaletteAction>((ch) => ({
            id: `jump-ch-${ch.id}`,
            group: "跳转章节",
            label: ch.title,
            hint: `${ch.word_count.toLocaleString()} 字`,
            icon: <FileText className="w-3.5 h-3.5" />,
            onSelect: () => selectChapter(ch),
          })),
        ]}
      />
    </div>
  );
}
