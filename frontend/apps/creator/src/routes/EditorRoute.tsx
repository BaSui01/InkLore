import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  BookOpen,
  PanelLeft,
  ArrowLeft,
  Edit3,
  Search,
  Bot,
  Save,
  ChevronDown,
  ShieldCheck,
  FileText,
  CheckCircle2,
  CloudUpload,
  Plus,
  Download,
  Minus,
  X,
  Maximize2,
  Minimize2,
} from "lucide-react";
import {
  Button,
  Badge,
  Modal,
  Input,
  ErrorPresenter,
  StatusBanner,
  DiffView,
  cn,
  useToast,
  isImeComposing,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { RecoveryRepository, type RecoverySnapshot } from "@inklore/recovery";
import { useTranslation } from "@inklore/i18n";
import {
  ArtifactView,
  Volume,
  Chapter,
  Character,
  LoreEntry,
  Novel,
  LlmModel,
  isApiError,
  isValidRevision,
} from "@inklore/contracts";
import { useCreatorSession } from "../context/CreatorSessionContext";
import { countCodePoints, normalizeLf, downloadEditorDraft } from "./editorText";
import { useWorkbenchPrefs } from "../features/agent-workbench";
import { AgentWorkbench } from "./AgentWorkbench";
import { PlainTextEditor } from "./PlainTextEditor";
import { ConflictResolutionModal } from "./ConflictResolutionModal";
import { ConfirmChapterModal } from "./ConfirmChapterModal";
import { WritingProgress } from "../components/WritingProgress";
import { ComplianceReviewModal } from "./ComplianceReviewModal";
import { ExportNovelDialog } from "./ExportNovelDialog";

export interface EditorRouteProps {
  novelId: string;
  initialAgentLaunch?: {
    role: "architect" | "writer";
    instruction?: string;
    definitionId?: string;
  } | null;
  onConsumeAgentLaunch?: () => void;
  onBack: () => void;
}

const SIDEBAR_WIDTH_KEY = "inklore.creator.editorSidebarWidth";
const DEFAULT_SIDEBAR_WIDTH = 260;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 360;

type MobileTab = "chapters" | "writing" | "ai";

function clampSidebarWidth(value: number): number {
  return Math.min(Math.max(value, MIN_SIDEBAR_WIDTH), MAX_SIDEBAR_WIDTH);
}

function readStoredSidebarWidth(): number {
  if (typeof window === "undefined") return DEFAULT_SIDEBAR_WIDTH;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (!raw) return DEFAULT_SIDEBAR_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_SIDEBAR_WIDTH;
    return clampSidebarWidth(Math.round(parsed));
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

function writeStoredSidebarWidth(width: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function formatRecoveryHHMM(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "--:--";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

async function deleteChapterRecoveryDrafts(
  repo: RecoveryRepository,
  tenantId: string,
  userId: string,
  novelId: string,
  chapterId: string
): Promise<void> {
  const drafts = await repo.listDrafts(tenantId, userId, novelId);
  const matching = drafts.filter((item) => item.chapter_id === chapterId);
  await Promise.all(matching.map((item) => repo.removeDraft(item.recovery_id)));
}

export function EditorRoute({
  novelId,
  initialAgentLaunch,
  onConsumeAgentLaunch,
  onBack,
}: EditorRouteProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { isAuthenticated, principal } = useCreatorSession();

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 768px)").matches
      : true
  );
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 768px)").matches
      : true
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(readStoredSidebarWidth);
  const [zenMode, setZenMode] = useState(false);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>("writing");

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const wide = window.matchMedia("(min-width: 768px)");
    const handleChange = () => {
      setIsDesktop(wide.matches);
      setSidebarOpen(wide.matches);
    };
    handleChange();
    wide.addEventListener("change", handleChange);
    return () => wide.removeEventListener("change", handleChange);
  }, []);

  const [activeTab, setActiveTab] = useState<"settings" | "outline" | "catalog" | "docs">("catalog");
  const [sidebarSearch, setSidebarSearch] = useState("");
  const [fontSize, setFontSize] = useState(18);
  const [workbenchOpen, setWorkbenchOpen] = useState(() => {
    const params = new URL(window.location.href).searchParams;
    return (
      params.has("agentRun") ||
      params.has("agentCreate") ||
      params.get("agentOpen") === "1" ||
      Boolean(initialAgentLaunch)
    );
  });
  const initialAgentRole = (() => {
    if (initialAgentLaunch?.role) return initialAgentLaunch.role;
    const param = new URL(window.location.href).searchParams.get("agentRole");
    return param === "architect" || param === "writer" ? param : undefined;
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
  const { prefs: workbenchPrefs, updatePrefs: updateWorkbenchPrefs } = useWorkbenchPrefs();

  // 纯文本正文内容（遵循 00基线§2 与 03分册§2）
  const [bodyText, setBodyText] = useState("");

  // 真实后端实体状态
  const [novel, setNovel] = useState<Novel | null>(null);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [activeChapter, setActiveChapter] = useState<Chapter | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [lore, setLore] = useState<LoreEntry[]>([]);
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

  // Desktop left sidebar splitter drag
  const handleSidebarSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDesktop || e.button !== 0) return;
      e.preventDefault();
      const sidebarEl = sidebarRef.current;
      if (!sidebarEl) return;

      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = "none";
      setIsResizingSidebar(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const rect = sidebarEl.getBoundingClientRect();
        const nextWidth = clampSidebarWidth(Math.round(moveEvent.clientX - rect.left));
        setSidebarWidth(nextWidth);
        writeStoredSidebarWidth(nextWidth);
      };

      const cleanup = () => {
        document.body.style.userSelect = prevUserSelect;
        setIsResizingSidebar(false);
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [isDesktop]
  );

  const handleSidebarSplitterDoubleClick = useCallback(() => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    writeStoredSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
  }, []);

  const handleSidebarSplitterKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setSidebarWidth((prev) => {
        const next = clampSidebarWidth(prev - 10);
        writeStoredSidebarWidth(next);
        return next;
      });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setSidebarWidth((prev) => {
        const next = clampSidebarWidth(prev + 10);
        writeStoredSidebarWidth(next);
        return next;
      });
    } else if (e.key === "Home") {
      e.preventDefault();
      setSidebarWidth(MIN_SIDEBAR_WIDTH);
      writeStoredSidebarWidth(MIN_SIDEBAR_WIDTH);
    } else if (e.key === "End") {
      e.preventDefault();
      setSidebarWidth(MAX_SIDEBAR_WIDTH);
      writeStoredSidebarWidth(MAX_SIDEBAR_WIDTH);
    } else if (e.key === "Enter") {
      e.preventDefault();
      setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
      writeStoredSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    }
  }, []);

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
          novel_id: novelId,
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
    saveTimerRef.current = setTimeout(() => {
      if (!isComposingRef.current) void handleAutoSave(newText);
    }, 1200);
  };

  // 只读资源独立落位；失败只保留旧快照，绝不将错误转换成业务空列表。
  const loadNovelData = async () => {
    if (!novelId) return;
    const token = ++listLoadTokenRef.current;
    const [novelResult, volumesResult, chaptersResult, charactersResult, loreResult] =
      await Promise.allSettled([
        api.content.getNovel(novelId),
        api.content.listVolumes(novelId),
        api.content.listChapters(novelId),
        api.worldview.listCharacters(novelId),
        api.worldview.listLore(novelId),
      ]);
    if (token !== listLoadTokenRef.current) return;

    const failures = [novelResult, volumesResult, chaptersResult, charactersResult, loreResult].filter(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    const denied = failures.find(
      ({ reason }) => isApiError(reason) && [403, 404].includes(reason.httpStatus)
    );
    if (denied) {
      accessDeniedRef.current = true;
      setAccessDenied(true);
    }
    const invalidNovel = novelResult.status === "fulfilled" && novelResult.value?.id !== novelId;
    if (novelResult.status === "fulfilled" && !denied && !invalidNovel) {
      setNovel(novelResult.value);
      if (volumesResult.status === "fulfilled") setVolumes(volumesResult.value);
      if (charactersResult.status === "fulfilled") {
        setCharacters(charactersResult.value);
        setCharactersLoaded(true);
      }
      if (loreResult.status === "fulfilled") setLore(loreResult.value);
      if (chaptersResult.status === "fulfilled") {
        const items = chaptersResult.value;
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
            selectChapter(persistedChapter ?? items[0]);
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
    void loadNovelData();
    return () => {
      listLoadTokenRef.current += 1;
      bodyLoadTokenRef.current += 1;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    };
  }, [novelId]);

  useEffect(() => {
    let alive = true;
    setModelsLoaded(false);
    setModelsError(null);
    api.llm
      .listModels({ limit: 50 })
      .then((models) => {
        if (!alive) return;
        const active = (models || []).filter(
          (m) => m.model_type === "llm" && m.enabled !== false && m.status !== "offline"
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
  const selectChapter = (chapter: Chapter) => {
    if (chapter.id !== activeChapterRef.current?.id && agentInteractionPending) {
      setWorkbenchOpen(true);
      return;
    }
    if (
      chapter.id !== activeChapterRef.current?.id &&
      (dirtyRef.current || saveInFlightRef.current || saveIntentRef.current)
    ) {
      setSwitchBlocked(true);
      toast.warning(t("editor.switchBlocked"));
      return;
    }
    if (chapter.id === loadedChapterIdRef.current && !bodyLoadError) {
      if (!isDesktop) setMobileTab("writing");
      return;
    }
    if (activeChapterRef.current && activeChapterRef.current.id !== chapter.id) {
      const url = new URL(window.location.href);
      for (const key of ["agentRun", "agentCreate", "agentChapter"]) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, "", url);
      setWorkbenchOpen(false);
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
    if (!isDesktop) setMobileTab("writing");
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
            novelId,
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
            novelId,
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
        saveTimerRef.current = setTimeout(() => {
          if (!isComposingRef.current) void handleAutoSave(bodyTextRef.current);
        }, 1200);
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
  }, [api, getRecoveryRepo, novelId]);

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
        workbenchOpen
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
        novelId,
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
          novelId,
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
    if (agentInteractionPending) {
      setCreateChapterModalOpen(false);
      setWorkbenchOpen(true);
      return;
    }
    if (
      !newChapterTitle.trim() ||
      !novelId ||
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
        const createdVol = await api.content.createVolume(novelId, {
          title: "第一卷 正文卷",
          summary: "长篇主线第一卷",
        });
        setVolumes([createdVol]);
        volId = createdVol.id;
      }

      const createdChap = await api.content.createChapter(novelId, {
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
    if (!novel) {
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
    if (!isDesktop) setMobileTab("ai");
  };

  const handleAgentAdopt = (
    artifact: ArtifactView,
    selection: { text: string; startOffset: number; endOffset: number } | null | undefined,
    sourceSnapshot: string
  ) => {
    if (
      normalizeLf(bodyTextRef.current) !== sourceSnapshot ||
      artifact.is_partial ||
      !artifact.text_content ||
      artifact.target_resource_id !== activeChapterRef.current?.id ||
      artifact.source_revision !== revisionRef.current
    )
      return;
    const codepoints = Array.from(normalizeLf(bodyTextRef.current));
    let next: string;
    if (selection) {
      if (codepoints.slice(selection.startOffset, selection.endOffset).join("") !== selection.text)
        return;
      next = [
        ...codepoints.slice(0, selection.startOffset),
        ...Array.from(artifact.text_content),
        ...codepoints.slice(selection.endOffset),
      ].join("");
    } else {
      next = artifact.text_content;
    }
    handleBodyChange(normalizeLf(next));
    setWorkbenchOpen(false);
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
    const source = normalizeLf(bodyTextRef.current);
    const start = countCodePoints(source.slice(0, startUtf16));
    const end = countCodePoints(source.slice(0, endUtf16));
    openAgentWorkbench(start, end);
  };

  const downloadDraft = () => {
    downloadEditorDraft(bodyText, activeChapterRef.current?.id || "draft");
  };

  if (accessDenied) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] p-6 space-y-4" role="alert">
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

  const normalizedQuery = sidebarSearch.trim().toLowerCase();
  const filteredChapters = normalizedQuery
    ? chapters.filter((chap) => chap.title.toLowerCase().includes(normalizedQuery))
    : chapters;
  const filteredCharacters = normalizedQuery
    ? characters.filter(
        (c) =>
          c.name.toLowerCase().includes(normalizedQuery) ||
          (c.summary || "").toLowerCase().includes(normalizedQuery)
      )
    : characters;
  const filteredLore = normalizedQuery
    ? lore.filter(
        (item) =>
          item.title.toLowerCase().includes(normalizedQuery) ||
          item.content.toLowerCase().includes(normalizedQuery)
      )
    : lore;

  const isChapterLoaded = Boolean(activeChapter && loadedChapterId === activeChapter.id);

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
    !novel || (Boolean(activeChapter) && (!isChapterLoaded || saveStatus !== "saved"));
  const workbenchDisabledReason = !novel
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

  const showSidebarPanel = zenMode ? false : isDesktop ? sidebarOpen : mobileTab === "chapters";
  const showMainWritingPanel = isDesktop || mobileTab === "writing" || mobileTab === "ai";

  return (
    <div className="h-[100dvh] w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none">
      {/* 1. Top Bar */}
      <header className="min-h-[48px] border-b border-[var(--border-decorative)] px-2.5 sm:px-4 py-1.5 flex items-center justify-between gap-2 text-xs shrink-0 bg-[var(--bg-surface)]/92 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => {
              if (dirtyRef.current || saveInFlightRef.current || saveIntentRef.current) {
                setSwitchBlocked(true);
                toast.warning(t("editor.switchBlocked"));
              } else {
                onBack();
              }
            }}
            aria-label={t("editor.backHomeTitle")}
            title={t("editor.backHomeTitle")}
            className="h-8 w-8 shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </Button>

          {!zenMode && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpen((prev) => !prev)}
              aria-label={sidebarOpen ? t("editor.sidebarCollapse") : t("editor.sidebarExpand")}
              title={sidebarOpen ? t("editor.sidebarCollapse") : t("editor.sidebarExpand")}
              className="hidden md:inline-flex h-8 w-8 shrink-0"
            >
              <PanelLeft className="w-4 h-4" />
            </Button>
          )}

          <div className="hidden md:block h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

          <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[var(--bg-subtle)]/70 border border-[var(--border-subtle)] font-medium min-w-0 max-w-[160px] sm:max-w-[240px]">
            <BookOpen className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
            <span className="truncate text-[var(--text-primary)]">
              {novel?.title || t("editor.untitledNovel")}
            </span>
          </div>
        </div>

        {/* Right Section */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5 text-[var(--text-secondary)]">
          <Button
            type="button"
            variant={zenMode ? "primary" : "ghost"}
            size="sm"
            onClick={() => setZenMode((prev) => !prev)}
            title={t("editor.zenTitle")}
            icon={zenMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            className="hidden md:inline-flex h-7 px-2 text-xs"
          >
            {zenMode ? t("editor.zenExit") : t("editor.zenEnter")}
          </Button>
          {/* Metrics & Save Status */}
          <div className="hidden lg:flex items-center gap-2.5">
            <span
              aria-hidden="true"
              title={
                saveStatus === "saving"
                  ? t("editor.statusSyncing")
                  : saveStatus === "saved"
                    ? t("editor.statusSynced")
                    : t("editor.statusUnsaved")
              }
              className={`h-2 w-2 rounded-full shrink-0 ${
                saveStatus === "saving"
                  ? "bg-[var(--action-primary)] inklore-pulse-dot"
                  : saveStatus === "saved"
                    ? "bg-[var(--status-success)]"
                    : "bg-[var(--accent-gold)]"
              }`}
            />
            <span className="font-mono text-[var(--text-primary)] font-medium tabular-nums">
              {isChapterLoaded ? wordCount.toLocaleString() : "—"} {t("common.words")}
            </span>
            <span className="flex items-center gap-1 text-[var(--text-muted)] font-mono tabular-nums">
              <Edit3 className="w-3 h-3" />
              <span>rev.{isChapterLoaded ? currentRevision ?? "—" : "—"}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-xs font-medium tabular-nums">
            {!isChapterLoaded ? (
              <span className="hidden sm:inline text-[var(--text-muted)]" role="status">
                {bodyLoading ? t("editor.bodyLoading") : t("editor.bodyUnavailable")}
              </span>
            ) : saveStatus === "saving" ? (
              <span className="inline-flex items-center gap-1 text-[var(--status-warning)]">
                <CloudUpload className="w-3.5 h-3.5 animate-pulse" />
                <span className="hidden sm:inline">{t("common.saving")}</span>
              </span>
            ) : saveStatus === "saved" ? (
              <span className="inline-flex items-center gap-1 text-[var(--status-success)]">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">
                  {lastSaveTime ? t("editor.savedAt", lastSaveTime) : t("ws.saved")}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[var(--status-warning)]" role="status">
                <span className="h-2 w-2 rounded-full bg-[var(--status-warning)]" aria-hidden="true" />
                <span className="hidden sm:inline">{t("editor.unsaved")}</span>
              </span>
            )}
          </div>

          <div className="hidden sm:block h-4 w-px bg-[var(--border-subtle)]" />

          {/* Polished Font-Size Stepper Capsule */}
          <div
            className="hidden sm:inline-flex items-center rounded-full border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/70 p-0.5"
            role="group"
            aria-label={t("editor.fontSizeGroup")}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setFontSize((prev) => Math.max(14, prev - 1))}
              disabled={fontSize <= 14}
              aria-label={t("editor.fontSizeDown")}
              title={t("editor.fontSizeDown")}
              className="h-6 w-6 rounded-full"
            >
              <Minus className="w-3 h-3" />
            </Button>
            <span className="min-w-[36px] text-center font-mono text-[11px] font-medium tabular-nums text-[var(--text-primary)] px-1">
              {fontSize}px
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setFontSize((prev) => Math.min(24, prev + 1))}
              disabled={fontSize >= 24}
              aria-label={t("editor.fontSizeUp")}
              title={t("editor.fontSizeUp")}
              className="h-6 w-6 rounded-full"
            >
              <Plus className="w-3 h-3" />
            </Button>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!novel || saveStatus === "saving"}
            disabledReason={
              !novel
                ? t("editor.loadingNovel")
                : saveStatus === "saving"
                  ? t("editor.savingDraftWait")
                  : undefined
            }
            onClick={() => setExportOpen(true)}
            icon={<Download className="h-3.5 w-3.5" />}
            className="hidden sm:inline-flex"
          >
            {t("export.title")}
          </Button>

          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={saveStatus === "saving"}
            disabled={saveBlocked}
            disabledReason={saveDisabledReason}
            title={saveBlocked ? undefined : t("editor.saveTitle")}
            onClick={() => void handleAutoSave(bodyText)}
            icon={<Save className="w-3.5 h-3.5" />}
          >
            <span>{t("editor.saveAction")}</span>
            <kbd className="hidden xl:inline-block ml-1 rounded bg-[var(--action-on-primary)]/18 px-1 py-0.5 font-mono text-[10px] font-normal">
              ⌘S
            </kbd>
          </Button>

          {activeChapter &&
            (activeChapter.status === "confirmed" ? (
              <Badge size="sm" variant="success" className="shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{t("editor.confirmedBadge")}</span>
              </Badge>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmModalOpen(true)}
                disabled={confirmBlocked}
                disabledReason={confirmDisabledReason}
                title={confirmBlocked ? undefined : t("editor.confirmTitle")}
                icon={<CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-success)]" />}
                className="shrink-0"
              >
                <span className="hidden sm:inline">{t("editor.confirmAction")}</span>
                <span className="sm:hidden">{t("editor.confirmActionShort")}</span>
              </Button>
            ))}
        </div>
      </header>

      {/* Error / Status Banner Region */}
      {(loadError != null || bodyLoadError != null || saveError != null || switchBlocked) && (
        <div
          className="max-h-[38vh] overflow-y-auto border-b border-[var(--border-decorative)] bg-[var(--bg-surface)] px-4 py-2.5 space-y-2"
          role="region"
          aria-label={t("common.details")}
        >
          {loadError != null && (
            <ErrorPresenter
              error={loadError}
              variant="inline"
              context={{ operationLabel: t("editor.loadFailed") }}
              onRetry={() => void loadNovelData()}
            />
          )}
          {bodyLoadError != null && (
            <ErrorPresenter
              error={bodyLoadError}
              variant="inline"
              context={{ operationLabel: t("editor.bodyUnavailable") }}
              onRetry={() =>
                activeChapterRef.current && void loadChapterBody(activeChapterRef.current.id)
              }
            />
          )}
          {saveError != null && (
            <>
              <ErrorPresenter
                error={saveError}
                variant="inline"
                context={{ operationLabel: t("editor.saveFailed"), hasDraft: true }}
                onRetry={
                  saveIntentRef.current &&
                  (!isApiError(saveError) ||
                    saveError.httpStatus >= 500 ||
                    saveError.code === "platform.operation_in_progress")
                    ? () => void handleAutoSave(undefined, true)
                    : undefined
                }
              />
              {(!isApiError(saveError) ||
                saveError.httpStatus >= 500 ||
                saveError.code === "platform.operation_in_progress") && (
                <p className="text-xs font-medium text-[var(--status-warning)]">
                  {t("editor.saveUnknown")}
                </p>
              )}
            </>
          )}
          {switchBlocked && (
            <p role="alert" className="text-xs font-medium text-[var(--status-warning)]">
              {t("editor.switchBlocked")}
            </p>
          )}
          {(dirtyRef.current || saveIntentRef.current) && (
            <Button variant="outline" size="sm" onClick={downloadDraft}>
              {t("editor.downloadDraft")}
            </Button>
          )}
        </div>
      )}

      {/* 2. Workspace Body */}
      <div className="relative flex-1 flex overflow-hidden min-h-0">
        {/* Left Sidebar (Desktop Resizable + Mobile Chapters Tab) */}
        {showSidebarPanel && (
          <aside
            ref={sidebarRef}
            style={isDesktop ? { width: `${sidebarWidth}px` } : undefined}
            className={cn(
              "relative flex flex-col border-[var(--border-decorative)] bg-[var(--bg-surface)] shrink-0 min-h-0",
              isDesktop ? "border-r" : "w-full flex-1"
            )}
          >
            {/* Tabs */}
            <div className="h-10 border-b border-[var(--border-subtle)] flex items-center px-2 text-xs gap-1">
              <button
                type="button"
                onClick={() => setActiveTab("settings")}
                className={cn(
                  "flex-1 py-2 text-center border-b-2 transition-colors cursor-pointer tabular-nums",
                  activeTab === "settings"
                    ? "font-semibold text-[var(--action-primary)] border-[var(--action-primary)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                设定 ({characters.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("outline")}
                className={cn(
                  "flex-1 py-2 text-center border-b-2 transition-colors cursor-pointer",
                  activeTab === "outline"
                    ? "font-semibold text-[var(--action-primary)] border-[var(--action-primary)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                章纲
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("catalog")}
                className={cn(
                  "flex-1 py-2 text-center border-b-2 transition-colors cursor-pointer tabular-nums",
                  activeTab === "catalog"
                    ? "font-semibold text-[var(--action-primary)] border-[var(--action-primary)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                目录 ({chapters.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("docs")}
                className={cn(
                  "flex-1 py-2 text-center border-b-2 transition-colors cursor-pointer tabular-nums",
                  activeTab === "docs"
                    ? "font-semibold text-[var(--action-primary)] border-[var(--action-primary)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                文档 ({lore.length})
              </button>
            </div>

            {/* Sidebar Search */}
            <div className="p-2.5 pb-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
                <input
                  type="text"
                  value={sidebarSearch}
                  onChange={(e) => setSidebarSearch(e.target.value)}
                  placeholder="搜索章节与设定..."
                  aria-label="搜索章节与设定"
                  className="w-full h-8 rounded-lg pl-8 pr-7 text-xs bg-[var(--bg-subtle)]/70 border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]/25 focus:border-[var(--action-primary)] transition-colors"
                />
                {sidebarSearch && (
                  <button
                    type="button"
                    onClick={() => setSidebarSearch("")}
                    aria-label="清空搜索"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Sidebar Summary Bar */}
            <div className="px-3 py-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)] tabular-nums">
              <span>
                {chapters.length} 章节 · {isChapterLoaded ? wordCount.toLocaleString() : "—"} 字
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={
                  !chaptersLoaded ||
                  loadError != null ||
                  dirtyRef.current ||
                  saveInFlightRef.current
                }
                disabledReason={
                  !chaptersLoaded
                    ? t("common.loading")
                    : dirtyRef.current || saveInFlightRef.current
                      ? t("editor.switchBlocked")
                      : undefined
                }
                onClick={() => {
                  setCreateChapterError(null);
                  setCreateChapterModalOpen(true);
                }}
                icon={<Plus className="w-3 h-3" />}
                className="h-6 px-2 text-[11px] text-[var(--action-primary)]"
              >
                加章
              </Button>
            </div>

            {/* Sidebar Tab Content */}
            <div className="flex-1 overflow-y-auto p-2 space-y-1 text-xs">
              {activeTab === "catalog" && (
                <>
                  {!chaptersLoaded ? (
                    <div className="p-4 text-[var(--text-muted)]">
                      {loadError != null ? t("editor.loadFailed") : t("common.loading")}
                    </div>
                  ) : chapters.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[var(--text-muted)] space-y-2.5">
                      <FileText className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
                      <p>暂无章节</p>
                      <Button
                        size="sm"
                        variant="outline"
                        icon={<Plus className="w-3 h-3" />}
                        disabled={loadError != null || dirtyRef.current || saveInFlightRef.current}
                        onClick={() => {
                          setCreateChapterError(null);
                          setCreateChapterModalOpen(true);
                        }}
                      >
                        新建第一章
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between px-2 py-1 text-[var(--text-secondary)] font-semibold">
                        <div className="flex items-center gap-1 min-w-0">
                          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            {volumes[0]?.title || t("ws.unassigned")}
                          </span>
                        </div>
                        <span className="text-[11px] text-[var(--text-muted)] font-mono tabular-nums shrink-0">
                          {filteredChapters.length} 章
                        </span>
                      </div>

                      {filteredChapters.length === 0 ? (
                        <p className="p-4 text-center text-xs text-[var(--text-muted)]">
                          无匹配章节
                        </p>
                      ) : (
                        filteredChapters.map((chap, idx) => {
                          const isSelected = activeChapter?.id === chap.id;
                          return (
                            <button
                              type="button"
                              key={chap.id}
                              onClick={() => selectChapter(chap)}
                              className={cn(
                                "w-full text-left p-2.5 rounded-xl border space-y-1 cursor-pointer transition-colors",
                                isSelected
                                  ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/35 shadow-2xs"
                                  : "border-transparent hover:bg-[var(--bg-subtle)]/70"
                              )}
                            >
                              <div className="flex items-start gap-2">
                                <span
                                  className={cn(
                                    "px-1.5 py-0.5 rounded font-mono font-bold text-[10px] tabular-nums shrink-0",
                                    isSelected
                                      ? "bg-[var(--action-primary)] text-[var(--action-on-primary)]"
                                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                  )}
                                >
                                  {chap.order_index || idx + 1}
                                </span>
                                <div className="flex-1 font-medium text-[var(--text-primary)] line-clamp-1 leading-snug">
                                  {chap.title}
                                </div>
                                {chap.status === "confirmed" && (
                                  <CheckCircle2
                                    className="w-3.5 h-3.5 shrink-0 text-[var(--status-success)]"
                                    aria-label="已定稿"
                                  />
                                )}
                              </div>
                              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono tabular-nums pl-6">
                                <span>{chap.word_count.toLocaleString()} 字</span>
                                <span>rev.{chap.revision}</span>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </>
                  )}
                </>
              )}

              {activeTab === "outline" && (
                <div className="space-y-2 p-1">
                  <div className="font-semibold text-[var(--text-muted)] text-[11px] px-1">
                    卷章结构 ({volumes.length} 卷 · {chapters.length} 章)
                  </div>
                  {volumes.length === 0 && chapters.length === 0 ? (
                    <div className="p-4 text-center text-xs text-[var(--text-muted)]">
                      暂无卷章结构
                    </div>
                  ) : (
                    <>
                      {volumes.map((vol) => {
                        const volChapters = filteredChapters.filter((c) => c.volume_id === vol.id);
                        return (
                          <div
                            key={vol.id}
                            className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 p-2.5 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[var(--text-primary)] truncate">
                                {vol.title}
                              </span>
                              <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
                                {volChapters.length}
                              </Badge>
                            </div>
                            {volChapters.length > 0 && (
                              <div className="space-y-1 pl-2 border-l border-[var(--border-decorative)]">
                                {volChapters.map((chap) => (
                                  <button
                                    type="button"
                                    key={chap.id}
                                    onClick={() => selectChapter(chap)}
                                    className={cn(
                                      "w-full text-left px-2 py-1 rounded-md text-xs truncate cursor-pointer transition-colors",
                                      activeChapter?.id === chap.id
                                        ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                                    )}
                                  >
                                    {chap.title}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {filteredChapters.filter((c) => !c.volume_id).length > 0 && (
                        <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40 p-2.5 space-y-1">
                          <span className="font-semibold text-[var(--text-secondary)]">
                            {t("ws.unassigned")}
                          </span>
                          {filteredChapters
                            .filter((c) => !c.volume_id)
                            .map((chap) => (
                              <button
                                type="button"
                                key={chap.id}
                                onClick={() => selectChapter(chap)}
                                className="block w-full text-left px-2 py-1 rounded-md text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] truncate cursor-pointer"
                              >
                                {chap.title}
                              </button>
                            ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {activeTab === "settings" && (
                <div className="space-y-2 p-1">
                  <div className="font-semibold text-[var(--text-muted)] text-[11px] px-1 tabular-nums">
                    登场人物 ({filteredCharacters.length})
                  </div>
                  {!charactersLoaded ? (
                    <div className="p-4 text-center text-xs text-[var(--text-muted)]">
                      {loadError != null ? t("editor.loadFailed") : t("common.loading")}
                    </div>
                  ) : filteredCharacters.length === 0 ? (
                    <div className="p-4 text-center text-xs text-[var(--text-muted)]">
                      暂无角色记录
                    </div>
                  ) : (
                    filteredCharacters.map((c) => (
                      <div
                        key={c.id}
                        className="p-2.5 rounded-xl bg-[var(--bg-subtle)]/50 border border-[var(--border-decorative)] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--text-primary)] truncate">
                            {c.name}
                          </span>
                          <Badge
                            size="sm"
                            variant={c.role_type === "protagonist" ? "success" : "secondary"}
                          >
                            {c.role_type === "protagonist" ? "主角" : "配角"}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                          {c.summary || "暂无描述"}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === "docs" && (
                <div className="space-y-2 p-1">
                  <div className="font-semibold text-[var(--text-muted)] text-[11px] px-1 tabular-nums">
                    世界观设定集 ({filteredLore.length})
                  </div>
                  {filteredLore.length === 0 ? (
                    <div className="p-4 text-center text-xs text-[var(--text-muted)]">
                      暂无设定条目
                    </div>
                  ) : (
                    filteredLore.map((entry) => (
                      <div
                        key={entry.id}
                        className="p-2.5 rounded-xl bg-[var(--bg-subtle)]/50 border border-[var(--border-decorative)] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--text-primary)] truncate">
                            {entry.title}
                          </span>
                          <Badge size="sm" variant="secondary">
                            {entry.category}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-[var(--text-secondary)] line-clamp-3 leading-relaxed">
                          {entry.content}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Sidebar Footer */}
            <div className="h-8 border-t border-[var(--border-subtle)] px-3 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="font-mono truncate max-w-[160px] tabular-nums">
                ID: {activeChapter?.id || novelId}
              </span>
              {isDesktop && (
                <span className="font-mono tabular-nums text-[10px]">{sidebarWidth}px</span>
              )}
            </div>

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

        {/* Center Main Writing Area */}
        {showMainWritingPanel && (
          <main className="min-w-0 flex-1 flex flex-col overflow-y-auto bg-[var(--bg-canvas)]">
            <div className="w-full max-w-4xl mx-auto px-3 sm:px-8 py-4 sm:py-6 space-y-4">
              {novel && !accessDenied && (
                <WritingProgress key={novel.id} novel={novel} onChanged={setNovel} />
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-5 h-5 text-[var(--action-primary)] shrink-0" />
                  <h1 className="inklore-brand-serif text-lg sm:text-xl font-bold text-[var(--text-primary)] tracking-tight truncate">
                    {activeChapter?.title ||
                      (novel ? `《${novel.title}》正文创作` : "正文写作工作台")}
                  </h1>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {/* 动态推理模型自选下拉器 */}
                  {(() => {
                    const hasActiveModel = availableModels.some(
                      (m) => m.id === workbenchPrefs.modelId
                    );
                    const selectionInvalid =
                      modelsLoaded &&
                      availableModels.length > 0 &&
                      Boolean(workbenchPrefs.modelId) &&
                      !hasActiveModel;
                    const selectValue = hasActiveModel ? workbenchPrefs.modelId : "";
                    return (
                      <div
                        className={cn(
                          "flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] border text-[var(--text-primary)] shadow-2xs font-medium",
                          selectionInvalid
                            ? "border-[var(--status-danger)]/50 text-[var(--status-danger)]"
                            : modelsLoaded && availableModels.length === 0
                              ? "border-[var(--status-warning)]/50 text-[var(--status-warning)]"
                              : "border-[var(--border-decorative)]"
                        )}
                      >
                        <Bot className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                        <span className="text-[var(--text-muted)] shrink-0">
                          {t("editor.modelLabel")}:
                        </span>
                        <select
                          value={selectValue}
                          disabled={!modelsLoaded || availableModels.length === 0}
                          onChange={(e) => updateWorkbenchPrefs({ modelId: e.target.value })}
                          aria-label={t("editor.modelLabel")}
                          className="bg-transparent font-medium text-[var(--text-primary)] outline-none cursor-pointer max-w-[150px] truncate text-xs disabled:cursor-not-allowed disabled:opacity-70"
                          title={
                            selectionInvalid
                              ? t("agentWorkbench.modelSelectionInvalid")
                              : modelsLoaded && availableModels.length === 0
                                ? t("agentWorkbench.noModelsBlocked")
                                : t("editor.modelSelectorTip")
                          }
                        >
                          {!modelsLoaded ? (
                            <option value="">{t("editor.modelLoading")}</option>
                          ) : availableModels.length === 0 ? (
                            <option value="">{t("agentWorkbench.noModelsAvailable")}</option>
                          ) : (
                            <>
                              {!hasActiveModel ? (
                                <option value="" disabled>
                                  {selectionInvalid
                                    ? t("agentWorkbench.modelInvalidShort")
                                    : t("agentWorkbench.selectModelPrompt")}
                                </option>
                              ) : null}
                              {availableModels.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.title || m.name || m.id}
                                </option>
                              ))}
                            </>
                          )}
                        </select>
                      </div>
                    );
                  })()}

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openAgentWorkbench()}
                    disabled={workbenchBlocked}
                    disabledReason={workbenchDisabledReason}
                    icon={<Bot className="h-3.5 w-3.5 text-[var(--action-primary)]" />}
                    className="hidden sm:inline-flex"
                  >
                    {t("agentWorkbench.open")}
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setComplianceModalOpen(true)}
                    disabled={complianceBlocked}
                    disabledReason={complianceDisabledReason}
                    title={complianceBlocked ? undefined : t("editor.complianceCheckTip")}
                    icon={<ShieldCheck className="w-3.5 h-3.5 text-[var(--status-success)]" />}
                  >
                    {t("editor.complianceCheck")}
                  </Button>
                </div>
              </div>

              {/* Chapter Title Callout */}
              {activeChapter && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-[var(--bg-subtle)]/75 border border-[var(--border-decorative)] text-xs">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {activeChapter.title}
                  </span>
                  <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                    <span>{isChapterLoaded ? `${wordCount.toLocaleString()} 字` : "—"}</span>
                    <span>·</span>
                    <span>rev.{isChapterLoaded ? currentRevision ?? "—" : "—"}</span>
                  </div>
                </div>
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

              {/* Body Text Editor Area (原生纯文本多行文本框) */}
              <div className="rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] shadow-xs min-h-[520px] focus-within:border-[var(--action-primary)]/50 transition-colors">
                {!chaptersLoaded ? (
                  <div className="p-12 text-center text-sm text-[var(--text-muted)]" role="status">
                    {loadError != null ? t("editor.loadFailed") : t("common.loading")}
                  </div>
                ) : chapters.length === 0 ? (
                  <div className="p-12 text-center text-[var(--text-muted)] space-y-3">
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
                  <PlainTextEditor
                    value={bodyText}
                    onChange={handleBodyChange}
                    onSave={() => void handleAutoSave(bodyText)}
                    onOpenWorkbench={handleOpenWorkbench}
                    fontSize={fontSize}
                    disabled={bodyLoading}
                  />
                ) : (
                  <div className="p-12 text-center text-sm text-[var(--text-muted)]" role="status">
                    {bodyLoading ? t("editor.bodyLoading") : t("editor.bodyUnavailable")}
                  </div>
                )}
              </div>
            </div>
          </main>
        )}
      </div>

      {/* 3. Desktop Bottom Status Bar */}
      <footer className="hidden md:flex h-8 border-t border-[var(--border-decorative)] px-4 items-center justify-between text-xs text-[var(--text-muted)] shrink-0 bg-[var(--bg-surface)]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-medium text-[var(--text-primary)] truncate tabular-nums">
            {activeChapter?.title || "暂无章节"} ·{" "}
            {isChapterLoaded ? wordCount.toLocaleString() : "—"} 字
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={complianceBlocked}
            disabledReason={complianceDisabledReason}
            onClick={() => setComplianceModalOpen(true)}
            icon={<ShieldCheck className="w-3.5 h-3.5 text-[var(--status-warning)]" />}
            className="h-6 px-2 text-[11px]"
          >
            {t("editor.complianceCheck")}
          </Button>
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
            onClick={() => {
              if (!novel || workbenchBlocked) {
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

      {/* Create Chapter Modal */}
      <Modal
        open={createChapterModalOpen}
        onClose={() => {
          if (!creatingChapter) setCreateChapterModalOpen(false);
        }}
        dirty={Boolean(newChapterTitle.trim())}
        title="在数据库中创建新章节"
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button
              variant="ghost"
              disabled={creatingChapter}
              onClick={() => setCreateChapterModalOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingChapter}
              disabled={!newChapterTitle.trim()}
              onClick={handleCreateChapter}
            >
              确认创建
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {createChapterError != null && (
            <ErrorPresenter
              error={createChapterError}
              variant="inline"
              context={{ operationLabel: "新建章节" }}
            />
          )}
          <label
            htmlFor="editor-new-chapter-title"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            章节标题
          </label>
          <Input
            id="editor-new-chapter-title"
            value={newChapterTitle}
            onChange={(e) => setNewChapterTitle(e.target.value)}
            onPressEnter={() => {
              if (!creatingChapter && newChapterTitle.trim()) {
                void handleCreateChapter();
              }
            }}
            placeholder="例如：第1章 诸神审判，我以魔血染青天"
          />
        </div>
      </Modal>

      {/* 409 版本冲突解决弹窗 */}
      {activeChapter && (
        <ConflictResolutionModal
          open={conflictModalOpen}
          chapterId={activeChapter.id}
          localBody={bodyText}
          onClose={() => setConflictModalOpen(false)}
          onUseServer={handleUseServer}
          onOverwriteWithLocal={handleOverwriteWithLocal}
        />
      )}

      {/* 离线草稿对比与恢复弹窗 */}
      {activeChapter && recoveryDraft && (
        <Modal
          open={recoveryDiffOpen}
          onClose={() => setRecoveryDiffOpen(false)}
          maxWidth="4xl"
          title={
            <div className="flex flex-wrap items-center gap-2">
              <span>离线草稿对比与恢复</span>
              <Badge size="sm" variant="warning" className="font-mono tabular-nums">
                保存于 {formatRecoveryHHMM(recoveryDraft.snapshot.saved_at)}
              </Badge>
            </div>
          }
          footer={
            <div className="flex flex-wrap items-center justify-between w-full gap-2">
              <Button variant="ghost" onClick={() => setRecoveryDiffOpen(false)}>
                取消
              </Button>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  loading={clearingRecovery}
                  onClick={() => void handleDismissRecoveryDraft()}
                >
                  忽略并清理
                </Button>
                <Button variant="primary" onClick={handleRestoreRecoveryDraft}>
                  恢复本地草稿
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              请核对服务端当前版本与本地离线备份的差异。点击「恢复本地草稿」将把本地内容载入编辑器（需手动或自动保存同步至云端）。
            </p>
            <DiffView
              left={{
                resourceId: activeChapter.id,
                revision: recoveryDraft.serverRevision,
                contentHash: "",
                text: recoveryDraft.serverBody,
                status: "loaded",
              }}
              right={{
                resourceId: activeChapter.id,
                revision: recoveryDraft.snapshot.base_revision,
                contentHash: recoveryDraft.snapshot.base_hash,
                text: recoveryDraft.snapshot.draft,
                status: "loaded",
              }}
              leftLabel="服务端当前正文"
              rightLabel={`本地离线草稿 (${formatRecoveryHHMM(recoveryDraft.snapshot.saved_at)})`}
              readOnly
            />
          </div>
        </Modal>
      )}

      {/* 章节正式确认与事实入账弹窗 */}
      {activeChapter && (
        <ConfirmChapterModal
          open={confirmModalOpen}
          novelId={novelId}
          chapter={activeChapter}
          onClose={() => setConfirmModalOpen(false)}
          onSuccess={(confirmation) => {
            const updated = confirmation.chapter;
            revisionRef.current = updated.revision;
            setCurrentRevision(updated.revision);
            setActiveChapter(updated);
            activeChapterRef.current = updated;
            setChapters(chapters.map((c) => (c.id === updated.id ? updated : c)));
            void loadNovelData();
          }}
        />
      )}

      <AgentWorkbench
        open={workbenchOpen}
        novelId={novelId}
        novelRevision={novel?.revision ?? null}
        chapterId={activeChapter?.id || ""}
        chapterRevision={currentRevision}
        chapterText={bodyText}
        models={availableModels}
        modelsLoaded={modelsLoaded}
        modelsError={modelsError}
        selectedModelId={workbenchPrefs.modelId}
        initialAgentRole={initialAgentRole}
        initialDefinitionId={initialAgentLaunch?.definitionId}
        initialInstruction={initialAgentLaunch?.instruction}
        initialSelection={workbenchSelection}
        onConsumeLaunch={onConsumeAgentLaunch}
        onClose={() => {
          setWorkbenchOpen(false);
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

      {/* Compliance review suggestions require the author to apply them. */}
      <ExportNovelDialog
        key={novelId}
        open={exportOpen}
        novelId={novelId}
        onClose={() => setExportOpen(false)}
      />
      <ComplianceReviewModal
        open={complianceModalOpen}
        onClose={() => setComplianceModalOpen(false)}
        api={api}
        novelId={novelId}
        chapterId={activeChapter?.id || ""}
        chapterRevision={currentRevision || 1}
        chapterTitle={activeChapter?.title || ""}
        bodyText={bodyText}
        onAdoptSuggestion={handleAdoptComplianceSuggestion}
      />
    </div>
  );
}
