import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  BookMarked,
  BookOpen,
  ChevronRight,
  Compass,
  GitFork,
  Pencil,
  Plus,
  Share2,
  Trash2,
  Users,
} from "lucide-react";
import {
  AuthenticatedImage,
  Badge,
  Button,
  ConfirmDialog,
  Input,
  Modal,
  SegmentedControl,
  Textarea,
  cn,
  useToast,
} from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { useWorkspaceSync } from "../../context/WorkspaceSyncContext";
import { Character, CharacterProfile, LoreCategory, LoreEntry, Novel, WorldRelation } from "@inklore/contracts";
import { isCenterSelectionActive, type CenterWorkspaceSelection } from "./workspaceSelection";

export type WorldviewSubTab = "book" | "characters" | "lore" | "relations";

export interface SidebarWorldviewTabProps {
  effectiveNovelId: string;
  novel: Novel | null;
  characters: Character[];
  charactersLoaded: boolean;
  lore: LoreEntry[];
  relations: WorldRelation[];
  loadingExtra: boolean;
  searchQuery: string;
  centerSelection?: CenterWorkspaceSelection;
  onSelectCenter?: (selection: CenterWorkspaceSelection) => void;
  onNovelUpdated: (novel: Novel) => void;
  onCharactersChange: React.Dispatch<React.SetStateAction<Character[]>>;
  onLoreChange: React.Dispatch<React.SetStateAction<LoreEntry[]>>;
  onRelationsChange: React.Dispatch<React.SetStateAction<WorldRelation[]>>;
}

const NOVEL_CATEGORY_SUGGESTIONS = ["玄幻", "仙侠", "科幻", "都市", "悬疑", "历史", "奇幻", "轻小说"];

type BackendRoleType = "protagonist" | "supporting" | "antagonist" | "other";

const ROLE_OPTIONS: Array<{ value: BackendRoleType; label: string }> = [
  { value: "protagonist", label: "主角 (protagonist)" },
  { value: "supporting", label: "配角 (supporting)" },
  { value: "antagonist", label: "反派 (antagonist)" },
  { value: "other", label: "龙套/其他 (other)" },
];

const LORE_CATEGORY_OPTIONS: Array<{ value: LoreCategory; label: string }> = [
  { value: "faction", label: "势力组织 (faction)" },
  { value: "place", label: "地理疆域 (place)" },
  { value: "system", label: "修炼/规则体系 (system)" },
  { value: "item", label: "神兵法宝 (item)" },
  { value: "history", label: "历史纪年 (history)" },
  { value: "other", label: "其他设定 (other)" },
];

const PREDICATE_SUGGESTIONS = ["师徒", "宿敌", "盟友", "亲属", "隶属", "挚爱", "主仆", "同门"];

type RelationSemanticKind = "conflict" | "affiliation" | "lore" | "interpersonal";

interface EntityMeta {
  id: string;
  name: string;
  kind: "character" | "lore";
  dotVar: string;
}

function classifyRelationSemantic(
  rel: WorldRelation,
  entityMetaMap: Map<string, EntityMeta>
): RelationSemanticKind {
  const pred = rel.predicate || "";
  if (/敌|宿敌|对立|冲突|背叛|仇|击杀|克制|猜忌/.test(pred)) return "conflict";
  if (/隶属|掌管|坐镇|加入|门下|弟子|首座|创立|统领|归属/.test(pred)) return "affiliation";
  const sub = entityMetaMap.get(rel.subject_id);
  const obj = entityMetaMap.get(rel.object_id);
  if (
    sub?.kind === "lore" ||
    obj?.kind === "lore" ||
    /传承|重构|研造|校准|持有|秘闻|推演|功法|法宝/.test(pred)
  ) {
    return "lore";
  }
  return "interpersonal";
}

function semanticAccentVar(kind: RelationSemanticKind): string {
  switch (kind) {
    case "conflict":
      return "var(--status-danger)";
    case "affiliation":
      return "var(--status-success)";
    case "lore":
      return "var(--action-primary)";
    default:
      return "var(--status-warning)";
  }
}

function normalizeRoleForBackend(role: string | undefined): BackendRoleType {
  if (role === "protagonist" || role === "supporting" || role === "antagonist") return role;
  return "other";
}

function roleLabel(role: string | undefined): string {
  switch (role) {
    case "protagonist":
      return "主角";
    case "antagonist":
      return "反派";
    case "supporting":
      return "配角";
    default:
      return "其他";
  }
}

function normalizeLoreCategory(cat: string | undefined): LoreCategory {
  if (
    cat === "faction" ||
    cat === "place" ||
    cat === "system" ||
    cat === "item" ||
    cat === "history" ||
    cat === "other"
  ) {
    return cat;
  }
  if (cat === "power_system") return "system";
  if (cat === "geography") return "place";
  return "other";
}

function loreCategoryLabel(cat: string): string {
  switch (normalizeLoreCategory(cat)) {
    case "faction":
      return "势力";
    case "place":
      return "地点";
    case "system":
      return "体系";
    case "item":
      return "器物";
    case "history":
      return "历史";
    default:
      return "其他";
  }
}

function parseAliases(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[,，\n]+/)) {
    const trimmed = part.trim().slice(0, 60);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= 20) break;
  }
  return result;
}

function profileStr(profile: CharacterProfile | undefined, key: string): string {
  const v = profile?.[key];
  return typeof v === "string" ? v : "";
}

export function SidebarWorldviewTab({
  effectiveNovelId,
  novel,
  characters,
  charactersLoaded,
  lore,
  relations,
  loadingExtra,
  searchQuery,
  centerSelection,
  onSelectCenter,
  onNovelUpdated,
  onCharactersChange,
  onLoreChange,
  onRelationsChange,
}: SidebarWorldviewTabProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { highlightedIds } = useWorkspaceSync();

  const [subTab, setSubTab] = useState<WorldviewSubTab>("book");

  // Novel Meta Edit Modal
  const [novelModalOpen, setNovelModalOpen] = useState(false);
  const [novelTitle, setNovelTitle] = useState("");
  const [novelCategory, setNovelCategory] = useState("");
  const [novelSummary, setNovelSummary] = useState("");
  const [novelLogline, setNovelLogline] = useState("");
  const [novelTone, setNovelTone] = useState("");
  const [novelPov, setNovelPov] = useState("");
  const [novelAudience, setNovelAudience] = useState("");
  const [novelTargetWords, setNovelTargetWords] = useState("100000");
  const [novelTargetDate, setNovelTargetDate] = useState("");
  const [novelTags, setNovelTags] = useState("");
  const [savingNovel, setSavingNovel] = useState(false);

  // Character Modal State
  const [charModalOpen, setCharModalOpen] = useState(false);
  const [editingChar, setEditingChar] = useState<Character | null>(null);
  const [charName, setCharName] = useState("");
  const [charRole, setCharRole] = useState<BackendRoleType>("supporting");
  const [charAliases, setCharAliases] = useState("");
  const [charDesc, setCharDesc] = useState("");
  const [charFaction, setCharFaction] = useState("");
  const [charPersonality, setCharPersonality] = useState("");
  const [charAbilities, setCharAbilities] = useState("");
  const [charMotivation, setCharMotivation] = useState("");
  const [charStatus, setCharStatus] = useState<"active" | "archived">("active");
  const [savingChar, setSavingChar] = useState(false);
  const [deletingChar, setDeletingChar] = useState<Character | null>(null);
  const [charDeleting, setCharDeleting] = useState(false);

  // Lore Modal State
  const [loreModalOpen, setLoreModalOpen] = useState(false);
  const [editingLore, setEditingLore] = useState<LoreEntry | null>(null);
  const [loreTitle, setLoreTitle] = useState("");
  const [loreCategory, setLoreCategory] = useState<LoreCategory>("system");
  const [loreDesc, setLoreDesc] = useState("");
  const [loreStatus, setLoreStatus] = useState<"active" | "archived">("active");
  const [savingLore, setSavingLore] = useState(false);
  const [deletingLore, setDeletingLore] = useState<LoreEntry | null>(null);
  const [loreDeleting, setLoreDeleting] = useState(false);

  // Relation Modal State
  const [relModalOpen, setRelModalOpen] = useState(false);
  const [editingRel, setEditingRel] = useState<WorldRelation | null>(null);
  const [relSubjectId, setRelSubjectId] = useState("");
  const [relPredicate, setRelPredicate] = useState("");
  const [relObjectId, setRelObjectId] = useState("");
  const [relWeight, setRelWeight] = useState("60");
  const [relDesc, setRelDesc] = useState("");
  const [relStatus, setRelStatus] = useState<"active" | "retired">("active");
  const [savingRel, setSavingRel] = useState(false);
  const [deletingRel, setDeletingRel] = useState<WorldRelation | null>(null);
  const [relDeleting, setRelDeleting] = useState(false);
  const [relKindFilter, setRelKindFilter] = useState<"all" | "interpersonal" | "lore">("all");

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const entityOptions = useMemo(() => {
    const chars = characters.map((c) => ({ id: c.id, label: `[角色] ${c.name}`, name: c.name }));
    const lores = lore.map((l) => ({ id: l.id, label: `[设定] ${l.title}`, name: l.title }));
    return [...chars, ...lores];
  }, [characters, lore]);

  const entityMetaMap = useMemo(() => {
    const map = new Map<string, EntityMeta>();
    for (const c of characters) {
      const dotVar =
        c.role_type === "protagonist"
          ? "var(--action-primary)"
          : c.role_type === "antagonist"
            ? "var(--status-danger)"
            : "var(--status-warning)";
      map.set(c.id, { id: c.id, name: c.name, kind: "character", dotVar });
    }
    for (const l of lore) {
      map.set(l.id, { id: l.id, name: l.title, kind: "lore", dotVar: "var(--status-success)" });
    }
    return map;
  }, [characters, lore]);

  const entityNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of entityOptions) map.set(opt.id, opt.name);
    return map;
  }, [entityOptions]);

  const filteredCharacters = useMemo(() => {
    if (!normalizedQuery) return characters;
    return characters.filter(
      (c) =>
        c.name.toLowerCase().includes(normalizedQuery) ||
        (c.description || c.summary || "").toLowerCase().includes(normalizedQuery) ||
        (c.aliases || []).some((a) => a.toLowerCase().includes(normalizedQuery))
    );
  }, [characters, normalizedQuery]);

  const filteredLore = useMemo(() => {
    if (!normalizedQuery) return lore;
    return lore.filter(
      (l) =>
        l.title.toLowerCase().includes(normalizedQuery) ||
        (l.description || l.content || "").toLowerCase().includes(normalizedQuery)
    );
  }, [lore, normalizedQuery]);

  const filteredRelations = useMemo(() => {
    return relations.filter((r) => {
      if (relKindFilter !== "all") {
        const subKind = entityMetaMap.get(r.subject_id)?.kind;
        const objKind = entityMetaMap.get(r.object_id)?.kind;
        const involvesLore = subKind === "lore" || objKind === "lore";
        if (relKindFilter === "interpersonal" && involvesLore) return false;
        if (relKindFilter === "lore" && !involvesLore) return false;
      }
      if (!normalizedQuery) return true;
      const subName = entityNameMap.get(r.subject_id) || "";
      const objName = entityNameMap.get(r.object_id) || "";
      return (
        r.predicate.toLowerCase().includes(normalizedQuery) ||
        r.description.toLowerCase().includes(normalizedQuery) ||
        subName.toLowerCase().includes(normalizedQuery) ||
        objName.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [relations, relKindFilter, normalizedQuery, entityNameMap, entityMetaMap]);

  // --- Novel Meta ---
  const openEditNovelModal = () => {
    if (!novel) return;
    setNovelTitle(novel.title);
    setNovelCategory(novel.category || "");
    setNovelSummary(novel.summary || "");
    setNovelLogline(novel.logline || "");
    setNovelTone(novel.tone || "");
    setNovelPov(novel.narrative_pov || "");
    setNovelAudience(novel.target_audience || "");
    setNovelTargetWords(String(novel.target_words ?? 100000));
    setNovelTargetDate(novel.target_completion_date || "");
    setNovelTags((novel.tags ?? []).join(", "));
    setNovelModalOpen(true);
  };

  const handleSaveNovel = async () => {
    if (!novel || !novelTitle.trim()) return;
    const targetWords = Math.max(0, Math.min(100000000, Math.round(Number(novelTargetWords) || 0)));
    const parsedTags = novelTags
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setSavingNovel(true);
    try {
      const updated = await api.content.updateNovel(novel.id, {
        expected_revision: novel.revision,
        title: novelTitle.trim(),
        summary: novelSummary.trim(),
        category: novelCategory.trim() || "未分类",
        target_words: targetWords,
        target_completion_date: novelTargetDate.trim() || null,
        logline: novelLogline.trim(),
        tags: parsedTags,
        tone: novelTone.trim(),
        narrative_pov: novelPov.trim(),
        target_audience: novelAudience.trim(),
        cover_file_id: novel.cover_file_id ?? null,
        cover_prompt: novel.cover_prompt ?? "",
      });
      onNovelUpdated(updated);
      setNovelModalOpen(false);
      toast.success("已更新书籍介绍");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_update_novel_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingNovel(false);
    }
  };

  // --- Character CRUD ---
  const openCreateChar = () => {
    setEditingChar(null);
    setCharName("");
    setCharRole("supporting");
    setCharAliases("");
    setCharDesc("");
    setCharFaction("");
    setCharPersonality("");
    setCharAbilities("");
    setCharMotivation("");
    setCharStatus("active");
    setCharModalOpen(true);
  };

  const openEditChar = (c: Character) => {
    setEditingChar(c);
    setCharName(c.name);
    setCharRole(normalizeRoleForBackend(c.role_type));
    setCharAliases((c.aliases || []).join(", "));
    setCharDesc(c.description || c.summary || "");
    setCharFaction(profileStr(c.profile, "faction"));
    setCharPersonality(profileStr(c.profile, "personality"));
    setCharAbilities(profileStr(c.profile, "abilities"));
    setCharMotivation(profileStr(c.profile, "motivation"));
    setCharStatus(c.status === "archived" ? "archived" : "active");
    setCharModalOpen(true);
  };

  const handleSaveChar = async () => {
    if (!effectiveNovelId || !charName.trim()) return;
    setSavingChar(true);
    try {
      const profile: Record<string, unknown> = { ...(editingChar?.profile || {}) };
      if (charFaction.trim()) profile.faction = charFaction.trim();
      else delete profile.faction;
      if (charPersonality.trim()) profile.personality = charPersonality.trim();
      else delete profile.personality;
      if (charAbilities.trim()) profile.abilities = charAbilities.trim();
      else delete profile.abilities;
      if (charMotivation.trim()) profile.motivation = charMotivation.trim();
      else delete profile.motivation;

      const aliases = parseAliases(charAliases);

      if (editingChar) {
        const updated = await api.worldview.updateCharacter(editingChar.id, {
          expected_revision: editingChar.revision,
          name: charName.trim().slice(0, 60),
          description: charDesc.trim(),
          aliases,
          role_type: charRole,
          status: charStatus,
          portrait_file_id: editingChar.portrait_file_id ?? null,
          profile,
        });
        onCharactersChange((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        toast.success(`已更新角色：${updated.name}`);
      } else {
        const created = await api.worldview.createCharacter(effectiveNovelId, {
          name: charName.trim().slice(0, 60),
          description: charDesc.trim(),
          aliases,
          role_type: charRole,
          portrait_file_id: null,
          profile,
        });
        onCharactersChange((prev) => [...prev, created]);
        toast.success(`已创建角色：${created.name}`);
      }
      setCharModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_character_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingChar(false);
    }
  };

  const handleDeleteChar = async () => {
    if (!deletingChar) return;
    setCharDeleting(true);
    try {
      await api.worldview.deleteCharacter(deletingChar.id, deletingChar.revision);
      const removedId = deletingChar.id;
      onCharactersChange((prev) => prev.filter((c) => c.id !== removedId));
      onRelationsChange((prev) => prev.filter((r) => r.subject_id !== removedId && r.object_id !== removedId));
      if (isCenterSelectionActive(centerSelection, "character", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingChar(null);
      toast.success("角色已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_character_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCharDeleting(false);
    }
  };

  // --- Lore CRUD ---
  const openCreateLore = () => {
    setEditingLore(null);
    setLoreTitle("");
    setLoreCategory("system");
    setLoreDesc("");
    setLoreStatus("active");
    setLoreModalOpen(true);
  };

  const openEditLore = (item: LoreEntry) => {
    setEditingLore(item);
    setLoreTitle(item.title);
    setLoreCategory(normalizeLoreCategory(item.category));
    setLoreDesc(item.description || item.content || "");
    setLoreStatus(item.status === "archived" ? "archived" : "active");
    setLoreModalOpen(true);
  };

  const handleSaveLore = async () => {
    if (!effectiveNovelId || !loreTitle.trim()) return;
    setSavingLore(true);
    try {
      if (editingLore) {
        const updated = await api.worldview.updateLore(editingLore.id, {
          expected_revision: editingLore.revision,
          title: loreTitle.trim().slice(0, 120),
          description: loreDesc.trim(),
          category: loreCategory,
          status: loreStatus,
          portrait_file_id: editingLore.portrait_file_id ?? null,
          profile: editingLore.profile || {},
        });
        onLoreChange((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
        toast.success(`已更新词条：${updated.title}`);
      } else {
        const created = await api.worldview.createLore(effectiveNovelId, {
          title: loreTitle.trim().slice(0, 120),
          description: loreDesc.trim(),
          category: loreCategory,
          portrait_file_id: null,
          profile: {},
        });
        onLoreChange((prev) => [...prev, created]);
        toast.success(`已创建词条：${created.title}`);
      }
      setLoreModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_lore_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingLore(false);
    }
  };

  const handleDeleteLore = async () => {
    if (!deletingLore) return;
    setLoreDeleting(true);
    try {
      await api.worldview.deleteLore(deletingLore.id, deletingLore.revision);
      const removedId = deletingLore.id;
      onLoreChange((prev) => prev.filter((l) => l.id !== removedId));
      onRelationsChange((prev) => prev.filter((r) => r.subject_id !== removedId && r.object_id !== removedId));
      if (isCenterSelectionActive(centerSelection, "lore", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingLore(null);
      toast.success("词条已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_lore_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setLoreDeleting(false);
    }
  };

  // --- Relation CRUD ---
  const openCreateRel = () => {
    if (entityOptions.length < 2) {
      toast.info("请至少先创建两个角色或世界观词条，再建立关系");
      return;
    }
    setEditingRel(null);
    setRelSubjectId(entityOptions[0].id);
    setRelObjectId(entityOptions[1].id);
    setRelPredicate("盟友");
    setRelWeight("70");
    setRelDesc("");
    setRelStatus("active");
    setRelModalOpen(true);
  };

  const openEditRel = (rel: WorldRelation) => {
    setEditingRel(rel);
    setRelSubjectId(rel.subject_id);
    setRelObjectId(rel.object_id);
    setRelPredicate(rel.predicate);
    setRelWeight(String(rel.weight));
    setRelDesc(rel.description || "");
    setRelStatus(rel.status === "retired" ? "retired" : "active");
    setRelModalOpen(true);
  };

  const handleSaveRel = async () => {
    if (!effectiveNovelId || !relSubjectId || !relObjectId || !relPredicate.trim()) return;
    const weight = Math.max(0, Math.min(100, Math.round(Number(relWeight) || 0)));
    setSavingRel(true);
    try {
      if (editingRel) {
        const updated = await api.worldview.updateRelation(editingRel.id, {
          expected_revision: editingRel.revision,
          subject_id: relSubjectId,
          predicate: relPredicate.trim().slice(0, 60),
          object_id: relObjectId,
          description: relDesc.trim().slice(0, 2000),
          weight,
          status: relStatus,
        });
        onRelationsChange((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        toast.success("已更新关系边");
      } else {
        const created = await api.worldview.createRelation(effectiveNovelId, {
          subject_id: relSubjectId,
          predicate: relPredicate.trim().slice(0, 60),
          object_id: relObjectId,
          description: relDesc.trim().slice(0, 2000),
          weight,
        });
        onRelationsChange((prev) => [...prev, created]);
        toast.success("已创建关系边");
      }
      setRelModalOpen(false);
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_save_relation_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSavingRel(false);
    }
  };

  const handleDeleteRel = async () => {
    if (!deletingRel) return;
    setRelDeleting(true);
    try {
      const removedId = deletingRel.id;
      await api.worldview.deleteRelation(removedId, deletingRel.revision);
      onRelationsChange((prev) => prev.filter((r) => r.id !== removedId));
      if (isCenterSelectionActive(centerSelection, "relation", removedId)) {
        onSelectCenter?.({ kind: "chapter" });
      }
      setDeletingRel(null);
      toast.success("关系边已删除");
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_delete_relation_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setRelDeleting(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <SegmentedControl
        size="sm"
        fullWidth
        ariaLabel="设定分类"
        value={subTab}
        onChange={setSubTab}
        options={[
          { value: "book", label: "书籍" },
          { value: "characters", label: `角色 ${characters.length}` },
          { value: "lore", label: `词条 ${lore.length}` },
          { value: "relations", label: `关系 ${relations.length}` },
        ]}
      />

      {/* 0. Book Intro & Meta */}
      {subTab === "book" && (
        <div className="space-y-2">
          {!novel ? (
            <div className="p-4 text-center text-xs text-[var(--text-muted)]">{t("common.loading")}</div>
          ) : (
            <div
              role="button"
              tabIndex={0}
              aria-pressed={isCenterSelectionActive(centerSelection, "book")}
              onClick={() => onSelectCenter?.({ kind: "book" })}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectCenter?.({ kind: "book" });
                }
              }}
              className={cn(
                "rounded-lg border p-2.5 space-y-2.5 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/40",
                isCenterSelectionActive(centerSelection, "book")
                  ? "border-[var(--action-primary)]/25 bg-[var(--action-primary)]/8"
                  : "border-transparent hover:bg-[var(--bg-subtle)]/55"
              )}
            >
              <div className="flex items-start gap-2.5">
                <div className="w-11 aspect-[3/4] rounded-md overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-paper)] shrink-0 flex items-center justify-center">
                  {novel.cover_file_id ? (
                    <AuthenticatedImage
                      src={`/v1/platform/files/${encodeURIComponent(novel.cover_file_id)}/download`}
                      alt={novel.title}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <BookOpen className="w-4 h-4 text-[var(--action-primary)]/60" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-start justify-between gap-1.5">
                    <span className="font-semibold text-sm text-[var(--text-primary)] truncate">
                      {novel.title}
                    </span>
                    <button
                      type="button"
                      aria-label="编辑书籍介绍"
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditNovelModal();
                      }}
                      className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-[var(--text-muted)] tabular-nums">
                    <Badge size="sm" variant="secondary">
                      {novel.category || "未分类"}
                    </Badge>
                    <span className="font-mono">
                      {novel.word_count.toLocaleString()} / {novel.target_words.toLocaleString()} 字
                    </span>
                  </div>
                </div>
              </div>

              {novel.logline?.trim() && (
                <p className="text-[11px] text-[var(--text-primary)] line-clamp-2 leading-relaxed">
                  {novel.logline}
                </p>
              )}

              {novel.summary?.trim() && (
                <p className="text-[11px] text-[var(--text-secondary)] line-clamp-4 leading-relaxed">
                  {novel.summary}
                </p>
              )}

              {(novel.tags?.length || 0) > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {(novel.tags || []).slice(0, 5).map((tag) => (
                    <Badge key={tag} size="sm" variant="outline">
                      {tag}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 1. Characters */}
      {subTab === "characters" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
              登场人物 ({filteredCharacters.length})
            </span>
            <Button size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} onClick={openCreateChar} className="h-6 px-2 text-[11px] text-[var(--action-primary)]">
              新增角色
            </Button>
          </div>
          {!charactersLoaded ? (
            <div className="p-4 text-center text-xs text-[var(--text-muted)]">{t("common.loading")}</div>
          ) : filteredCharacters.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <Users className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无角色记录</p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/45">
              {filteredCharacters.map((c) => {
                const isSelected = isCenterSelectionActive(centerSelection, "character", c.id);
                const initialChar = c.name.trim().slice(0, 1) || "角";
                return (
                <div
                  key={c.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => onSelectCenter?.({ kind: "character", id: c.id })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCenter?.({ kind: "character", id: c.id });
                    }
                  }}
                  className={cn(
                    "group px-2 py-2 rounded-lg border space-y-1 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/40",
                    isSelected
                      ? "border-[var(--action-primary)]/25 bg-[var(--action-primary)]/8"
                      : "border-transparent hover:bg-[var(--bg-subtle)]/60"
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="h-6 w-6 rounded-full overflow-hidden bg-[var(--action-primary)]/12 text-[var(--action-primary)] text-[11px] font-bold flex items-center justify-center shrink-0">
                        {c.portrait_file_id ? (
                          <AuthenticatedImage
                            src={`/v1/platform/files/${encodeURIComponent(c.portrait_file_id)}/download`}
                            alt={c.name}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          initialChar
                        )}
                      </span>
                      <span className="font-semibold text-[var(--text-primary)] truncate">{c.name}</span>
                      {highlightedIds[c.id] && (
                        <span className="shrink-0 rounded-full bg-[var(--action-primary)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--action-primary)]">
                          {highlightedIds[c.id].action === "created" ? "AI 新建" : "AI 更新"}
                        </span>
                      )}
                      <Badge size="sm" variant={c.role_type === "protagonist" ? "success" : "secondary"}>
                        {roleLabel(c.role_type)}
                      </Badge>
                      {c.status === "archived" && (
                        <Badge size="sm" variant="warning">
                          已归档
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditChar(c);
                        }}
                        aria-label={`编辑角色 ${c.name}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingChar(c);
                        }}
                        aria-label={`删除角色 ${c.name}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <p className="pl-8 text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                    {c.description || c.summary || "暂无描述"}
                  </p>
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. Lore Entries */}
      {subTab === "lore" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
              设定词条 ({filteredLore.length})
            </span>
            <Button size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} onClick={openCreateLore} className="h-6 px-2 text-[11px] text-[var(--action-primary)]">
              新增词条
            </Button>
          </div>
          {filteredLore.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <BookMarked className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>暂无世界观词条</p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/45">
              {filteredLore.map((item) => {
                const isSelected = isCenterSelectionActive(centerSelection, "lore", item.id);
                return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => onSelectCenter?.({ kind: "lore", id: item.id })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectCenter?.({ kind: "lore", id: item.id });
                    }
                  }}
                  className={cn(
                    "group px-2 py-2 rounded-lg border space-y-1 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/40",
                    isSelected
                      ? "border-[var(--action-primary)]/25 bg-[var(--action-primary)]/8"
                      : "border-transparent hover:bg-[var(--bg-subtle)]/60"
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {item.title}
                      </span>
                      <Badge size="sm" variant="secondary">
                        {loreCategoryLabel(item.category)}
                      </Badge>
                      {item.status === "archived" && (
                        <Badge size="sm" variant="warning">
                          已归档
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditLore(item);
                        }}
                        aria-label={`编辑词条 ${item.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingLore(item);
                        }}
                        aria-label={`删除词条 ${item.title}`}
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                    {item.description || item.content || "暂无说明"}
                  </p>
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 3. Relations */}
      {subTab === "relations" && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums whitespace-nowrap">
              关系网络 ({filteredRelations.length})
            </span>
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus className="w-3 h-3" />}
              onClick={openCreateRel}
              className="h-6 px-2 text-[11px] text-[var(--action-primary)] whitespace-nowrap shrink-0"
            >
              新增关系
            </Button>
          </div>

          {(characters.length > 0 || lore.length > 0) && (
            <button
              type="button"
              onClick={() => onSelectCenter?.({ kind: "worldview_graph" })}
              style={{
                background: isCenterSelectionActive(centerSelection, "worldview_graph")
                  ? "linear-gradient(135deg, color-mix(in srgb, var(--action-primary) 16%, var(--bg-paper)), color-mix(in srgb, var(--action-primary) 6%, var(--bg-surface)))"
                  : "linear-gradient(135deg, color-mix(in srgb, var(--action-primary) 10%, var(--bg-paper)), var(--bg-surface))",
              }}
              className={cn(
                "group w-full flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-all cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40",
                isCenterSelectionActive(centerSelection, "worldview_graph")
                  ? "border-[var(--action-primary)] shadow-xs"
                  : "border-[var(--action-primary)]/28 hover:border-[var(--action-primary)]/70"
              )}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  style={{
                    backgroundColor: "color-mix(in srgb, var(--action-primary) 14%, var(--bg-paper))",
                    color: "var(--action-primary)",
                  }}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--action-primary)]/20"
                >
                  <Share2 className="w-3.5 h-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                    全书关系图谱
                  </div>
                  <div className="truncate font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                    {characters.length + lore.length} 节点 · {relations.length} 链路
                  </div>
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-[var(--action-primary)] opacity-75 group-hover:translate-x-0.5 transition-transform shrink-0" />
            </button>
          )}

          {relations.length >= 4 && (
            <div className="flex items-center gap-1 px-0.5">
              {(
                [
                  { key: "all", label: "全部" },
                  { key: "interpersonal", label: "人物羁绊" },
                  { key: "lore", label: "设定关联" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setRelKindFilter(opt.key)}
                  className={cn(
                    "flex-1 rounded-md py-1 text-[10.5px] font-medium transition-colors cursor-pointer",
                    relKindFilter === opt.key
                      ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                      : "text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {loadingExtra && relations.length === 0 ? (
            <div className="p-4 text-center text-xs text-[var(--text-muted)]">{t("common.loading")}</div>
          ) : filteredRelations.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--text-muted)] space-y-2">
              <GitFork className="w-6 h-6 mx-auto text-[var(--text-muted)]/60" />
              <p>{relations.length === 0 ? "暂无人物与设定关系" : "当前筛选下暂无关系链路"}</p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/45">
              {filteredRelations.map((rel) => {
                const isSelected = isCenterSelectionActive(centerSelection, "relation", rel.id);
                const subMeta = entityMetaMap.get(rel.subject_id);
                const objMeta = entityMetaMap.get(rel.object_id);
                const sem = classifyRelationSemantic(rel, entityMetaMap);
                const accent = semanticAccentVar(sem);
                return (
                  <div
                    key={rel.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => onSelectCenter?.({ kind: "relation", id: rel.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectCenter?.({ kind: "relation", id: rel.id });
                      }
                    }}
                    className={cn(
                      "group px-2 py-2.5 rounded-lg border space-y-1.5 transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--action-primary)]/40",
                      isSelected
                        ? "border-[var(--action-primary)]/25 bg-[var(--action-primary)]/8"
                        : "border-transparent hover:bg-[var(--bg-subtle)]/60"
                    )}
                  >
                    {/* Line 1: Subject -> Object + Weight / Quick Actions */}
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="min-w-0 flex-1 flex items-center gap-1 text-xs font-semibold text-[var(--text-primary)]">
                        <span
                          className="h-1.5 w-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: subMeta?.dotVar || "var(--text-muted)" }}
                        />
                        <span className="truncate">{subMeta?.name || entityNameMap.get(rel.subject_id) || "未知主体"}</span>
                        <ArrowRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                        <span
                          className="h-1.5 w-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: objMeta?.dotVar || "var(--text-muted)" }}
                        />
                        <span className="truncate">{objMeta?.name || entityNameMap.get(rel.object_id) || "未知客体"}</span>
                      </div>

                      <div className="relative flex items-center shrink-0">
                        <span
                          style={{
                            color: rel.weight >= 85 ? "var(--action-primary)" : "var(--text-muted)",
                          }}
                          className="font-mono text-[10px] font-semibold tabular-nums group-hover:opacity-0 transition-opacity"
                        >
                          {rel.weight}
                        </span>
                        <div className="absolute right-0 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity bg-[var(--bg-surface)]/95 rounded-md px-0.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectCenter?.({ kind: "worldview_graph", focusRelationId: rel.id });
                            }}
                            title="在全书关系图谱中定位"
                            aria-label={`在图谱中定位 ${rel.predicate}`}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--action-primary)] cursor-pointer"
                          >
                            <Compass className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditRel(rel);
                            }}
                            aria-label={`编辑关系 ${rel.predicate}`}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeletingRel(rel);
                            }}
                            aria-label={`删除关系 ${rel.predicate}`}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Line 2: Semantic Predicate Pill + Strength Bar */}
                    <div className="flex items-center justify-between gap-2">
                      <span
                        title={rel.predicate}
                        style={{
                          color: accent,
                          backgroundColor: `color-mix(in srgb, ${accent} 11%, transparent)`,
                          borderColor: `color-mix(in srgb, ${accent} 26%, transparent)`,
                        }}
                        className="inline-flex max-w-[152px] items-center truncate rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none"
                      >
                        <span className="truncate">{rel.predicate}</span>
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {rel.status === "retired" && (
                          <span className="text-[9.5px] text-[var(--text-muted)]">停用</span>
                        )}
                        <div
                          title={`羁绊强度 ${rel.weight}/100`}
                          className="h-1 w-10 rounded-full bg-[var(--bg-subtle)] overflow-hidden"
                        >
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(8, Math.min(100, rel.weight))}%`,
                              backgroundColor: accent,
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Line 3: Description */}
                    {rel.description && (
                      <p className="text-[11px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                        {rel.description}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Edit Novel Meta Modal */}
      <Modal
        open={novelModalOpen}
        onClose={() => {
          if (!savingNovel) setNovelModalOpen(false);
        }}
        title="编辑书籍介绍与基础设定"
        maxWidth="lg"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingNovel} onClick={() => setNovelModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingNovel}
              disabled={!novelTitle.trim()}
              onClick={handleSaveNovel}
            >
              保存修改
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">书名 *</label>
              <Input value={novelTitle} onChange={(e) => setNovelTitle(e.target.value)} placeholder="作品标题" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">题材分类</label>
              <Input
                value={novelCategory}
                onChange={(e) => setNovelCategory(e.target.value)}
                placeholder="如：玄幻 / 科幻"
                list="inklore-novel-categories"
              />
              <datalist id="inklore-novel-categories">
                {NOVEL_CATEGORY_SUGGESTIONS.map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">一句话核心卖点 (Logline)</label>
            <Input
              value={novelLogline}
              onChange={(e) => setNovelLogline(e.target.value)}
              placeholder="一句话概括核心冲突与看点"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">书籍简介</label>
            <Textarea
              rows={3}
              value={novelSummary}
              onChange={(e) => setNovelSummary(e.target.value)}
              placeholder="作品背景与主线简介"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">基调文风</label>
              <Input value={novelTone} onChange={(e) => setNovelTone(e.target.value)} placeholder="冷峻 / 热血 / 轻快" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">叙事视角</label>
              <Input value={novelPov} onChange={(e) => setNovelPov(e.target.value)} placeholder="第三人称限知" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">目标读者</label>
              <Input value={novelAudience} onChange={(e) => setNovelAudience(e.target.value)} placeholder="男频 / 女频 / 全年龄" />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">目标字数</label>
              <Input
                type="number"
                min={0}
                max={100000000}
                value={novelTargetWords}
                onChange={(e) => setNovelTargetWords(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">预计完本日期 (YYYY-MM-DD)</label>
              <Input
                type="date"
                value={novelTargetDate}
                onChange={(e) => setNovelTargetDate(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">标签（逗号分隔）</label>
            <Input
              value={novelTags}
              onChange={(e) => setNovelTags(e.target.value)}
              placeholder="修仙, 群像, 智斗"
            />
          </div>
        </div>
      </Modal>

      {/* Character Modal */}
      <Modal
        open={charModalOpen}
        onClose={() => { if (!savingChar) setCharModalOpen(false); }}
        title={editingChar ? "编辑角色档案" : "新建角色档案"}
        maxWidth="lg"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingChar} onClick={() => setCharModalOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={savingChar} disabled={!charName.trim()} onClick={handleSaveChar}>
              {editingChar ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">姓名 *</label>
              <Input value={charName} onChange={(e) => setCharName(e.target.value)} placeholder="角色姓名（1-60字）" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">角色定位</label>
              <select
                value={charRole}
                onChange={(e) => setCharRole(e.target.value as BackendRoleType)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">别名/称号（逗号分隔）</label>
            <Input value={charAliases} onChange={(e) => setCharAliases(e.target.value)} placeholder="青云剑仙, 小凡" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">角色传记与核心设定</label>
            <Textarea rows={3} value={charDesc} onChange={(e) => setCharDesc(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">所属阵营</label>
              <Input value={charFaction} onChange={(e) => setCharFaction(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">性格特征</label>
              <Input value={charPersonality} onChange={(e) => setCharPersonality(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">核心能力/境界</label>
              <Input value={charAbilities} onChange={(e) => setCharAbilities(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">核心动机</label>
              <Input value={charMotivation} onChange={(e) => setCharMotivation(e.target.value)} />
            </div>
          </div>
          {editingChar && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">状态</label>
              <select
                value={charStatus}
                onChange={(e) => setCharStatus(e.target.value as "active" | "archived")}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="active">活跃 (active)</option>
                <option value="archived">归档 (archived)</option>
              </select>
            </div>
          )}
        </div>
      </Modal>

      {/* Lore Modal */}
      <Modal
        open={loreModalOpen}
        onClose={() => { if (!savingLore) setLoreModalOpen(false); }}
        title={editingLore ? "编辑世界观词条" : "新建世界观词条"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingLore} onClick={() => setLoreModalOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={savingLore} disabled={!loreTitle.trim()} onClick={handleSaveLore}>
              {editingLore ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">词条标题 *</label>
              <Input value={loreTitle} onChange={(e) => setLoreTitle(e.target.value)} placeholder="如：青云门 / 灵力粒子" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">词条分类</label>
              <select
                value={loreCategory}
                onChange={(e) => setLoreCategory(e.target.value as LoreCategory)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {LORE_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">详细设定</label>
            <Textarea rows={4} value={loreDesc} onChange={(e) => setLoreDesc(e.target.value)} />
          </div>
          {editingLore && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">状态</label>
              <select
                value={loreStatus}
                onChange={(e) => setLoreStatus(e.target.value as "active" | "archived")}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="active">活跃 (active)</option>
                <option value="archived">归档 (archived)</option>
              </select>
            </div>
          )}
        </div>
      </Modal>

      {/* Relation Modal */}
      <Modal
        open={relModalOpen}
        onClose={() => { if (!savingRel) setRelModalOpen(false); }}
        title={editingRel ? "编辑关系边" : "新建关系边"}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" disabled={savingRel} onClick={() => setRelModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingRel}
              disabled={!relSubjectId || !relObjectId || !relPredicate.trim()}
              onClick={handleSaveRel}
            >
              {editingRel ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">主体 (Subject) *</label>
              <select
                value={relSubjectId}
                onChange={(e) => setRelSubjectId(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {entityOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">客体 (Object) *</label>
              <select
                value={relObjectId}
                onChange={(e) => setRelObjectId(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
              >
                {entityOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">关系谓词 *</label>
            <Input value={relPredicate} onChange={(e) => setRelPredicate(e.target.value)} placeholder="如：师徒 / 宿敌" />
            <div className="flex flex-wrap gap-1">
              {PREDICATE_SUGGESTIONS.map((p) => (
                <button
                  type="button"
                  key={p}
                  onClick={() => setRelPredicate(p)}
                  className="px-2 py-0.5 rounded-full text-[11px] border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">紧密度/权重 (0-100)</label>
              <Input type="number" min={0} max={100} value={relWeight} onChange={(e) => setRelWeight(e.target.value)} />
            </div>
            {editingRel && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">状态</label>
                <select
                  value={relStatus}
                  onChange={(e) => setRelStatus(e.target.value as "active" | "retired")}
                  className="w-full h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-2.5 text-sm text-[var(--text-primary)]"
                >
                  <option value="active">有效 (active)</option>
                  <option value="retired">已解除 (retired)</option>
                </select>
              </div>
            )}
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">关系说明</label>
            <Textarea rows={2} value={relDesc} onChange={(e) => setRelDesc(e.target.value)} />
          </div>
        </div>
      </Modal>

      {/* Delete Confirms */}
      <ConfirmDialog
        open={Boolean(deletingChar)}
        onClose={() => { if (!charDeleting) setDeletingChar(null); }}
        onConfirm={handleDeleteChar}
        loading={charDeleting}
        variant="danger"
        title="确认删除角色？"
        description={deletingChar ? `将删除角色「${deletingChar.name}」。` : undefined}
      />
      <ConfirmDialog
        open={Boolean(deletingLore)}
        onClose={() => { if (!loreDeleting) setDeletingLore(null); }}
        onConfirm={handleDeleteLore}
        loading={loreDeleting}
        variant="danger"
        title="确认删除词条？"
        description={deletingLore ? `将删除词条「${deletingLore.title}」。` : undefined}
      />
      <ConfirmDialog
        open={Boolean(deletingRel)}
        onClose={() => { if (!relDeleting) setDeletingRel(null); }}
        onConfirm={handleDeleteRel}
        loading={relDeleting}
        variant="danger"
        title="确认删除关系？"
        description={deletingRel ? `将删除关系「${deletingRel.predicate}」。` : undefined}
      />
    </div>
  );
}
