import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  GitFork,
  Plus,
  Share2,
  SlidersHorizontal,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { Badge, Button, Input, cn, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic, safeErrorText } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { Character, CharacterProfile, LoreEntry, MediaAsset, WorldRelation } from "@inklore/contracts";
import { useWorkspaceSync } from "../../context/WorkspaceSyncContext";
import type { CenterWorkspaceSelection } from "./workspaceSelection";
import { InlineEditableBlock } from "./InlineEditableBlock";
import { RichMarkdownEditor } from "./RichMarkdownEditor";
import { VisualAssetFrame } from "./VisualAssetFrame";

export interface CharacterCardPanelProps {
  novelId: string;
  character: Character;
  allCharacters: Character[];
  allLore?: LoreEntry[];
  relations: WorldRelation[];
  mediaAssets?: MediaAsset[];
  activeChapterTitle?: string;
  onBackToEditor?: () => void;
  onCharacterUpdated: (updated: Character) => void;
  onRelationCreated?: (created: WorldRelation) => void;
  onCollaborateCharacter?: (character: Character, missingLabels: string[]) => void;
  onMediaGenerated?: () => void;
  onSelectCenter?: (selection: CenterWorkspaceSelection) => void;
}

type BackendRoleType = "protagonist" | "supporting" | "antagonist" | "other";

const ROLE_OPTIONS: Array<{ value: BackendRoleType; label: string }> = [
  { value: "protagonist", label: "主角 (protagonist)" },
  { value: "supporting", label: "配角 (supporting)" },
  { value: "antagonist", label: "反派 (antagonist)" },
  { value: "other", label: "龙套/其他 (other)" },
];

const PROFILE_FIELD_LABELS: Array<{ key: string; label: string }> = [
  { key: "summary", label: "核心定位 / 一句话摘要" },
  { key: "faction", label: "所属势力 / 阵营" },
  { key: "personality", label: "性格特质" },
  { key: "abilities", label: "能力 / 技能 / 法宝" },
  { key: "motivation", label: "核心动机" },
  { key: "appearance", label: "外貌特征" },
  { key: "speech_style", label: "语言风格" },
  { key: "catchphrase", label: "口头禅" },
  { key: "flaw", label: "性格缺陷 / 弱点" },
  { key: "secret", label: "隐藏秘密" },
  { key: "background", label: "背景经历" },
  { key: "arc", label: "成长弧光" },
  { key: "notes", label: "作者备注" },
];

const KNOWN_PROFILE_KEYS = new Set(PROFILE_FIELD_LABELS.map((item) => item.key));
const STEREO_CORE_KEYS = new Set(["speech_style", "motivation", "flaw", "secret", "arc"]);
const QUICK_PREDICATES = ["挚友", "师徒", "宿敌", "效忠", "暗探", "亲属"];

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

function lifeStatusLabel(status: string | undefined): string {
  switch (status) {
    case "alive":
      return "存世";
    case "deceased":
    case "dead":
      return "已故";
    case "missing":
      return "下落不明";
    case "sealed":
      return "已封印";
    case "unknown":
      return "未知";
    default:
      return status || "";
  }
}

function profileStr(profile: CharacterProfile | undefined, key: string): string {
  const val = profile?.[key];
  return typeof val === "string" ? val : "";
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

export function CharacterCardPanel({
  novelId,
  character,
  allCharacters,
  allLore = [],
  relations,
  mediaAssets = [],
  onCharacterUpdated,
  onRelationCreated,
  onCollaborateCharacter,
  onMediaGenerated,
  onSelectCenter,
}: CharacterCardPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const api = getApiSDK();
  const { highlightedIds, publishChange } = useWorkspaceSync();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addRelOpen, setAddRelOpen] = useState(false);
  const [relTargetId, setRelTargetId] = useState("");
  const [relPredicate, setRelPredicate] = useState("");
  const [relWeight, setRelWeight] = useState(65);
  const [relDesc, setRelDesc] = useState("");
  const [creatingRel, setCreatingRel] = useState(false);

  const [name, setName] = useState(character.name);
  const [roleType, setRoleType] = useState<BackendRoleType>(normalizeRoleForBackend(character.role_type));
  const [status, setStatus] = useState<"active" | "archived">(
    character.status === "archived" ? "archived" : "active"
  );
  const [aliasesRaw, setAliasesRaw] = useState((character.aliases || []).join(", "));
  const [faction, setFaction] = useState(profileStr(character.profile, "faction"));
  const [personality, setPersonality] = useState(profileStr(character.profile, "personality"));
  const [abilities, setAbilities] = useState(profileStr(character.profile, "abilities"));
  const [motivation, setMotivation] = useState(profileStr(character.profile, "motivation"));

  useEffect(() => {
    setSettingsOpen(false);
    setName(character.name);
    setRoleType(normalizeRoleForBackend(character.role_type));
    setStatus(character.status === "archived" ? "archived" : "active");
    setAliasesRaw((character.aliases || []).join(", "));
    setFaction(profileStr(character.profile, "faction"));
    setPersonality(profileStr(character.profile, "personality"));
    setAbilities(profileStr(character.profile, "abilities"));
    setMotivation(profileStr(character.profile, "motivation"));
  }, [character.id, character.revision]);

  const charById = useMemo(() => {
    const map = new Map<string, Character>();
    for (const c of allCharacters) map.set(c.id, c);
    return map;
  }, [allCharacters]);

  const loreById = useMemo(() => {
    const map = new Map<string, LoreEntry>();
    for (const l of allLore) map.set(l.id, l);
    return map;
  }, [allLore]);

  const relatedLinks = useMemo(() => {
    return relations.filter((r) => r.subject_id === character.id || r.object_id === character.id);
  }, [relations, character.id]);

  const { extraProfileFields, missingStereoLabels } = useMemo(() => {
    const profile = character.profile || {};
    const items: Array<{ key: string; label: string; value: string }> = [];
    const missing: string[] = [];
    for (const field of PROFILE_FIELD_LABELS) {
      const value = profileStr(profile, field.key).trim();
      if (value || STEREO_CORE_KEYS.has(field.key)) {
        items.push({ key: field.key, label: field.label, value });
      }
      if (!value && STEREO_CORE_KEYS.has(field.key)) {
        missing.push(field.label);
      }
    }
    for (const [key, rawVal] of Object.entries(profile)) {
      if (KNOWN_PROFILE_KEYS.has(key)) continue;
      if (typeof rawVal === "string" && rawVal.trim()) {
        items.push({ key, label: key.replace(/_/g, " "), value: rawVal.trim() });
      }
    }
    return { extraProfileFields: items, missingStereoLabels: missing };
  }, [character.profile]);

  const relationTargetOptions = useMemo(() => {
    const opts: Array<{ id: string; label: string; group: string }> = [];
    for (const c of allCharacters) {
      if (c.id !== character.id) opts.push({ id: c.id, label: c.name, group: "角色" });
    }
    for (const l of allLore) {
      opts.push({ id: l.id, label: l.title, group: "世界观" });
    }
    return opts;
  }, [allCharacters, allLore, character.id]);

  const handleCreateInlineRelation = async () => {
    const pred = relPredicate.trim().slice(0, 60);
    if (!relTargetId || !pred) {
      toast.warning("请选择关联对象并填写关系称谓");
      return;
    }
    setCreatingRel(true);
    try {
      const created = await api.worldview.createRelation(novelId, {
        subject_id: character.id,
        predicate: pred,
        object_id: relTargetId,
        description: relDesc.trim().slice(0, 2000),
        weight: Math.max(0, Math.min(100, Math.round(relWeight))),
      });
      onRelationCreated?.(created);
      publishChange({
        novel_id: novelId,
        resource_type: "relation",
        resource_id: created.id,
        action: "created",
        title: created.predicate,
      });
      setAddRelOpen(false);
      setRelPredicate("");
      setRelDesc("");
      setRelTargetId("");
      toast.success(`已建立关系：${created.predicate}`);
    } catch (err) {
      reportSafeDiagnostic("creator.character_create_relation_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setCreatingRel(false);
    }
  };

  const isSyncedHighlight = Boolean(highlightedIds[character.id]);

  const handleSaveSettings = async () => {
    if (!name.trim()) {
      toast.warning("请填写角色名称");
      return;
    }
    setSaving(true);
    try {
      const nextProfile: Record<string, unknown> = { ...(character.profile || {}) };
      if (faction.trim()) nextProfile.faction = faction.trim();
      else delete nextProfile.faction;
      if (personality.trim()) nextProfile.personality = personality.trim();
      else delete nextProfile.personality;
      if (abilities.trim()) nextProfile.abilities = abilities.trim();
      else delete nextProfile.abilities;
      if (motivation.trim()) nextProfile.motivation = motivation.trim();
      else delete nextProfile.motivation;

      const updated = await api.worldview.updateCharacter(character.id, {
        expected_revision: character.revision,
        name: name.trim().slice(0, 60),
        description: (character.description || character.summary || "").trim(),
        aliases: parseAliases(aliasesRaw),
        role_type: roleType,
        status,
        portrait_file_id: character.portrait_file_id ?? null,
        profile: nextProfile,
      });
      onCharacterUpdated(updated);
      setSettingsOpen(false);
      toast.success(`已更新角色属性：${updated.name}`);
    } catch (err) {
      reportSafeDiagnostic("creator.character_card_update_failed", err);
      toast.error(safeErrorText(err, t));
    } finally {
      setSaving(false);
    }
  };

  const initialChar = character.name.trim().slice(0, 1) || "角";

  return (
    <div
      className={cn(
        "flex-1 min-h-0 flex flex-col w-full bg-[var(--bg-paper)] overflow-hidden transition-shadow duration-500",
        isSyncedHighlight && "ring-2 ring-inset ring-[var(--action-primary)]/45"
      )}
    >
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/45 px-5 sm:px-7 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--action-primary)]/12 text-xs font-bold text-[var(--action-primary)]"
            >
              {initialChar}
            </span>
            <h2 className="truncate text-base font-bold text-[var(--text-primary)]">
              {character.name}
            </h2>
            <Badge
              size="sm"
              variant={character.role_type === "protagonist" ? "success" : "secondary"}
            >
              {roleLabel(character.role_type)}
            </Badge>
            {character.status === "archived" && (
              <Badge size="sm" variant="warning">
                已归档
              </Badge>
            )}
            {isSyncedHighlight && (
              <Badge size="sm" variant="success" className="animate-pulse">
                {t("characterPanel.aiSyncedBadge")}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onCollaborateCharacter && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />}
              onClick={() => onCollaborateCharacter(character, missingStereoLabels)}
            >
              {t("characterPanel.aiOptimize")}
            </Button>
          )}
          {onSelectCenter && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              icon={<Share2 className="w-3.5 h-3.5" />}
              onClick={() => onSelectCenter({ kind: "worldview_graph" })}
            >
              全书关系图谱
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={settingsOpen ? "primary" : "outline"}
            icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            属性设置
          </Button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-6">
        <div className="w-full space-y-6 select-text">
          {settingsOpen && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">角色名称 *</label>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="角色姓名"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">角色定位</label>
                  <select
                    value={roleType}
                    onChange={(e) => setRoleType(e.target.value as BackendRoleType)}
                    className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
                  >
                    {ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">角色状态</label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value === "archived" ? "archived" : "active")}
                    className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
                  >
                    <option value="active">活跃</option>
                    <option value="archived">已归档</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">别名 / 称号（逗号分隔）</label>
                <Input
                  value={aliasesRaw}
                  onChange={(e) => setAliasesRaw(e.target.value)}
                  placeholder="例如：沈七，七师弟"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">所属势力 / 阵营</label>
                  <Input
                    value={faction}
                    onChange={(e) => setFaction(e.target.value)}
                    placeholder="例如：青云门大竹峰"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">性格特质</label>
                  <Input
                    value={personality}
                    onChange={(e) => setPersonality(e.target.value)}
                    placeholder="例如：冷静理智、重情守诺"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">能力 / 技能 / 法宝</label>
                  <Input
                    value={abilities}
                    onChange={(e) => setAbilities(e.target.value)}
                    placeholder="例如：灵气测绘、法宝改造"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">核心动机</label>
                  <Input
                    value={motivation}
                    onChange={(e) => setMotivation(e.target.value)}
                    placeholder="角色驱使行动的核心诉求"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={<X className="w-3.5 h-3.5" />}
                  disabled={saving}
                  onClick={() => {
                    setSettingsOpen(false);
                    setName(character.name);
                    setRoleType(normalizeRoleForBackend(character.role_type));
                    setStatus(character.status === "archived" ? "archived" : "active");
                    setAliasesRaw((character.aliases || []).join(", "));
                    setFaction(profileStr(character.profile, "faction"));
                    setPersonality(profileStr(character.profile, "personality"));
                    setAbilities(profileStr(character.profile, "abilities"));
                    setMotivation(profileStr(character.profile, "motivation"));
                  }}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  icon={<Check className="w-3.5 h-3.5" />}
                  loading={saving}
                  disabled={!name.trim()}
                  onClick={() => void handleSaveSettings()}
                >
                  保存属性
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-5 items-start">
              <VisualAssetFrame
                novelId={novelId}
                fileId={character.portrait_file_id}
                title={character.name}
                generateLabel="AI 生成形象图"
                emptyLabel="暂无角色形象图"
                mediaAssets={mediaAssets}
                onMediaGenerated={onMediaGenerated}
                buildDefaultPrompt={() =>
                  [
                    `小说角色立绘：${character.name}`,
                    roleLabel(character.role_type),
                    profileStr(character.profile, "faction")
                      ? `势力：${profileStr(character.profile, "faction")}`
                      : "",
                    profileStr(character.profile, "appearance")
                      ? `外貌：${profileStr(character.profile, "appearance")}`
                      : "",
                    profileStr(character.profile, "abilities")
                      ? `法宝技能：${profileStr(character.profile, "abilities")}`
                      : "",
                    profileStr(character.profile, "personality")
                      ? `气质：${profileStr(character.profile, "personality")}`
                      : "",
                    character.description || character.summary || "",
                  ]
                    .filter(Boolean)
                    .join("，")
                }
                onBoundFileId={async (nextFileId) => {
                  const updated = await api.worldview.updateCharacter(character.id, {
                    expected_revision: character.revision,
                    name: character.name,
                    description: character.description || character.summary || "",
                    aliases: character.aliases || [],
                    role_type: normalizeRoleForBackend(character.role_type),
                    status: character.status === "archived" ? "archived" : "active",
                    portrait_file_id: nextFileId,
                    profile: character.profile || {},
                  });
                  onCharacterUpdated(updated);
                }}
              />

              <div className="flex-1 min-w-0 w-full space-y-4">
                {((character.aliases?.length || 0) > 0 || character.gender || character.life_status) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {character.gender && (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
                        <User className="w-3 h-3 text-[var(--text-muted)]" />
                        {character.gender}
                      </span>
                    )}
                    {character.life_status && (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
                        状态：{lifeStatusLabel(character.life_status)}
                      </span>
                    )}
                    {(character.aliases || []).map((alias) => (
                      <span
                        key={alias}
                        className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-1 text-xs text-[var(--text-secondary)]"
                      >
                        别名 · {alias}
                      </span>
                    ))}
                  </div>
                )}

                <RichMarkdownEditor
                  label="人物小传与核心设定"
                  value={character.description || character.summary || ""}
                  emptyText="暂无人物描述，点击此处直接撰写..."
                  minRows={7}
                  onSave={async (nextDesc) => {
                    try {
                      const updated = await api.worldview.updateCharacter(character.id, {
                        expected_revision: character.revision,
                        name: character.name,
                        description: nextDesc.trim(),
                        aliases: character.aliases || [],
                        role_type: normalizeRoleForBackend(character.role_type),
                        status: character.status === "archived" ? "archived" : "active",
                        portrait_file_id: character.portrait_file_id ?? null,
                        profile: character.profile || {},
                      });
                      onCharacterUpdated(updated);
                    } catch (err) {
                      reportSafeDiagnostic("creator.character_desc_inline_save_failed", err);
                      toast.error(safeErrorText(err, t));
                      throw err;
                    }
                  }}
                />
              </div>
            </div>

            {(character.goals?.length || 0) > 0 && (
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-4 space-y-2">
                <h3 className="text-xs font-semibold text-[var(--text-muted)]">角色阶段目标</h3>
                <ul className="space-y-1.5 text-sm text-[var(--text-primary)]">
                  {(character.goals || []).map((goal, idx) => (
                    <li key={`${goal}-${idx}`} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[var(--action-primary)] shrink-0" />
                      <span>{goal}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {extraProfileFields.length > 0 && (
              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold text-[var(--text-muted)]">角色档案维度</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {extraProfileFields.map((field) => (
                    <InlineEditableBlock
                      key={field.key}
                      label={field.label}
                      value={field.value}
                      minRows={3}
                      className="p-3.5"
                      onSave={async (nextVal) => {
                        const nextProfile: Record<string, unknown> = { ...(character.profile || {}) };
                        if (nextVal.trim()) nextProfile[field.key] = nextVal.trim();
                        else delete nextProfile[field.key];
                        try {
                          const updated = await api.worldview.updateCharacter(character.id, {
                            expected_revision: character.revision,
                            name: character.name,
                            description: character.description || character.summary || "",
                            aliases: character.aliases || [],
                            role_type: normalizeRoleForBackend(character.role_type),
                            status: character.status === "archived" ? "archived" : "active",
                            portrait_file_id: character.portrait_file_id ?? null,
                            profile: nextProfile,
                          });
                          onCharacterUpdated(updated);
                        } catch (err) {
                          reportSafeDiagnostic("creator.character_profile_inline_save_failed", err);
                          toast.error(safeErrorText(err, t));
                          throw err;
                        }
                      }}
                    />
                  ))}
                </div>
              </section>
            )}

            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                  <GitFork className="w-3.5 h-3.5" />
                  <span>关联人物关系 ({relatedLinks.length})</span>
                </h3>
                <div className="flex items-center gap-2">
                  {relationTargetOptions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setAddRelOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--action-primary)] hover:underline cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t("characterPanel.addRelation")}</span>
                    </button>
                  )}
                  {onSelectCenter && (
                    <button
                      type="button"
                      onClick={() => onSelectCenter({ kind: "worldview_graph" })}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--action-primary)] hover:underline cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>查看全书关系图谱</span>
                    </button>
                  )}
                </div>
              </div>

              {addRelOpen && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-3.5 space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                        {t("characterPanel.relationTarget")}
                      </label>
                      <select
                        value={relTargetId}
                        onChange={(e) => setRelTargetId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
                      >
                        <option value="">请选择...</option>
                        {relationTargetOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            [{opt.group}] {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                        {t("characterPanel.relationPredicate")}
                      </label>
                      <Input
                        value={relPredicate}
                        onChange={(e) => setRelPredicate(e.target.value)}
                        placeholder="例如：同门暗敌"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {QUICK_PREDICATES.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setRelPredicate(preset)}
                        className={cn(
                          "rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer",
                          relPredicate === preset
                            ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-medium"
                            : "border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        )}
                      >
                        {preset}
                      </button>
                    ))}
                    <label className="ml-auto inline-flex items-center gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                      <span>{t("characterPanel.relationWeight")}: {relWeight}</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={relWeight}
                        onChange={(e) => setRelWeight(Number(e.target.value))}
                        className="w-20 accent-[var(--action-primary)]"
                      />
                    </label>
                  </div>
                  <Input
                    value={relDesc}
                    onChange={(e) => setRelDesc(e.target.value)}
                    placeholder={t("characterPanel.relationDesc")}
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setAddRelOpen(false)}>
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      loading={creatingRel}
                      disabled={!relTargetId || !relPredicate.trim()}
                      onClick={() => void handleCreateInlineRelation()}
                    >
                      {t("characterPanel.relationCreateBtn")}
                    </Button>
                  </div>
                </div>
              )}
              {relatedLinks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-muted)]">
                  暂无关联人物关系，可在左侧「设定 → 关系」中添加或由智能体自动抽取。
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {relatedLinks.map((rel) => {
                    const isSubject = rel.subject_id === character.id;
                    const otherId = isSubject ? rel.object_id : rel.subject_id;
                    const otherChar = charById.get(otherId);
                    const otherLore = loreById.get(otherId);
                    const otherName = otherChar?.name || otherLore?.title || otherId.slice(0, 8);
                    const handleJumpOther = otherChar
                      ? () => onSelectCenter?.({ kind: "character", id: otherChar.id })
                      : otherLore
                        ? () => onSelectCenter?.({ kind: "lore", id: otherLore.id })
                        : undefined;

                    return (
                      <div
                        key={rel.id}
                        className={cn(
                          "rounded-xl border bg-[var(--bg-surface)]/45 p-3 space-y-1.5 transition-all duration-500",
                          highlightedIds[rel.id]
                            ? "border-[var(--action-primary)]/55 ring-1 ring-[var(--action-primary)]/35"
                            : "border-[var(--border-subtle)]"
                        )}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span
                            className={cn(
                              "font-semibold",
                              isSubject ? "text-[var(--action-primary)]" : "text-[var(--text-primary)]"
                            )}
                          >
                            {isSubject ? character.name : otherName}
                          </span>
                          <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                          <button
                            type="button"
                            onClick={() => onSelectCenter?.({ kind: "relation", id: rel.id })}
                            className="cursor-pointer"
                            title="查看或编辑该关系"
                          >
                            <Badge size="sm" variant="default">
                              {rel.predicate}
                            </Badge>
                          </button>
                          <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                          {isSubject && handleJumpOther && onSelectCenter ? (
                            <button
                              type="button"
                              onClick={handleJumpOther}
                              className="font-semibold text-[var(--text-primary)] hover:text-[var(--action-primary)] hover:underline cursor-pointer"
                            >
                              {otherName}
                            </button>
                          ) : !isSubject ? (
                            <span className="font-semibold text-[var(--action-primary)]">
                              {character.name}
                            </span>
                          ) : (
                            <span className="font-semibold text-[var(--text-primary)]">{otherName}</span>
                          )}
                        </div>
                        {rel.description && (
                          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                            {rel.description}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
      </div>
    </div>
  );
}
