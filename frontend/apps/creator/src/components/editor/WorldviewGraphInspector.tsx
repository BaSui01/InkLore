import React from "react";
import { ArrowRight, GitFork, Link2, Plus, Route, Share2, X } from "lucide-react";
import { Badge, Button, Input, Modal, Textarea, cn } from "@inklore/ui";
import { getApiSDK } from "@inklore/transport";
import type { Character, LoreEntry, MediaAsset } from "@inklore/contracts";
import type { CenterWorkspaceSelection } from "./workspaceSelection";
import { VisualAssetFrame } from "./VisualAssetFrame";
import { GRAPH_PREDICATE_PRESETS } from "./worldviewGraphLayout";
import {
  edgeSemanticAccent,
  loreCategoryLabel,
  normalizeLoreCategory,
  normalizeRoleForBackend,
  roleLabel,
  type GraphEdgeItem,
  type GraphNodeItem,
  type PathTraceResult,
} from "./worldviewGraphTypes";

export interface TwoHopChainItem {
  targetNode: GraphNodeItem;
  bridgeNode: GraphNodeItem;
  firstPredicate: string;
  secondPredicate: string;
}

export interface WorldviewGraphInspectorProps {
  novelId: string;
  inspectedNode: GraphNodeItem | null;
  inspectedEdge: GraphEdgeItem | null;
  nodeById: Map<string, GraphNodeItem>;
  allNodes: GraphNodeItem[];
  inspectedNodeRelations: GraphEdgeItem[];
  twoHopChains: TwoHopChainItem[];
  traceCandidateNodes: GraphNodeItem[];
  traceTargetId: string;
  onChangeTraceTargetId: (id: string) => void;
  traceResult: PathTraceResult | null;
  renderNodeAvatarMini: (node: GraphNodeItem, sizeClass?: string) => React.ReactNode;
  mediaAssets: MediaAsset[];
  onMediaGenerated?: () => void;
  onCharacterUpdated?: (updated: Character) => void;
  onLoreUpdated?: (updated: LoreEntry) => void;
  onSelectCenter: (selection: CenterWorkspaceSelection) => void;
  onSelectNode: (nodeId: string) => void;
  onFocusNodeOnCanvas: (nodeId: string) => void;
  onCloseNodeInspector: () => void;
  onSelectEdge: (edgeId: string | null) => void;
  onOpenCreateRelationModal: (subjectId?: string) => void;
}

export function WorldviewGraphInspector({
  novelId,
  inspectedNode,
  inspectedEdge,
  nodeById,
  allNodes,
  inspectedNodeRelations,
  twoHopChains,
  traceCandidateNodes,
  traceTargetId,
  onChangeTraceTargetId,
  traceResult,
  renderNodeAvatarMini,
  mediaAssets,
  onMediaGenerated,
  onCharacterUpdated,
  onLoreUpdated,
  onSelectCenter,
  onSelectNode,
  onFocusNodeOnCanvas,
  onCloseNodeInspector,
  onSelectEdge,
  onOpenCreateRelationModal,
}: WorldviewGraphInspectorProps) {
  if (!inspectedNode && !inspectedEdge) return null;

  const api = getApiSDK();

  return (
    <aside
      data-graph-interactive="true"
      className="absolute right-4 top-3 bottom-3 z-30 w-[calc(100%-2rem)] sm:w-80 flex flex-col rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)]/92 shadow-xl backdrop-blur-xl overflow-hidden"
    >
      {inspectedNode && (
        <>
          <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-4 py-3">
            <div className="flex items-center gap-2 min-w-0">
              {renderNodeAvatarMini(inspectedNode, "w-7 h-7")}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="truncate text-sm font-bold text-[var(--text-primary)]">
                    {inspectedNode.label}
                  </h3>
                  <Badge
                    size="sm"
                    variant={
                      inspectedNode.roleType === "protagonist"
                        ? "success"
                        : inspectedNode.entityKind === "lore"
                          ? "info"
                          : "secondary"
                    }
                  >
                    {inspectedNode.entityKind === "character"
                      ? roleLabel(inspectedNode.roleType)
                      : loreCategoryLabel(inspectedNode.loreCategory)}
                  </Badge>
                </div>
                <p className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                  {inspectedNode.degree} 条直接关联
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {(inspectedNode.character || inspectedNode.loreItem) && (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    onSelectCenter(
                      inspectedNode.character
                        ? { kind: "character", id: inspectedNode.id }
                        : { kind: "lore", id: inspectedNode.id }
                    )
                  }
                  className="h-7 px-2.5 text-[11px]"
                >
                  打开详情卡
                </Button>
              )}
              <button
                type="button"
                aria-label="关闭检视面板"
                onClick={onCloseNodeInspector}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-4 select-text">
            {/* Direct Portrait / Concept Art Binder */}
            {inspectedNode.character && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)]">
                  <span>人物立绘形象</span>
                  <span>{inspectedNode.portraitFileId ? "已挂载" : "未挂载"}</span>
                </div>
                <VisualAssetFrame
                  compact
                  roundedFull
                  novelId={novelId}
                  fileId={inspectedNode.character.portrait_file_id}
                  title={inspectedNode.character.name}
                  generateLabel="AI 生成形象图"
                  emptyLabel="未挂图"
                  mediaAssets={mediaAssets}
                  onMediaGenerated={onMediaGenerated}
                  buildDefaultPrompt={() =>
                    [
                      `小说角色立绘：${inspectedNode.character!.name}`,
                      roleLabel(inspectedNode.character!.role_type),
                      inspectedNode.character!.description || inspectedNode.character!.summary || "",
                    ]
                      .filter(Boolean)
                      .join("，")
                  }
                  onBoundFileId={async (nextFileId) => {
                    const c = inspectedNode.character!;
                    const updated = await api.worldview.updateCharacter(c.id, {
                      expected_revision: c.revision,
                      name: c.name,
                      description: c.description || c.summary || "",
                      aliases: c.aliases || [],
                      role_type: normalizeRoleForBackend(c.role_type),
                      status: c.status === "archived" ? "archived" : "active",
                      portrait_file_id: nextFileId,
                      profile: c.profile || {},
                    });
                    onCharacterUpdated?.(updated);
                  }}
                />
              </div>
            )}

            {inspectedNode.loreItem && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)]">
                  <span>设定概念配图</span>
                  <span>{inspectedNode.portraitFileId ? "已挂载" : "未挂载"}</span>
                </div>
                <VisualAssetFrame
                  compact
                  novelId={novelId}
                  fileId={inspectedNode.loreItem.portrait_file_id}
                  title={inspectedNode.loreItem.title}
                  generateLabel="AI 生成设定图"
                  emptyLabel="未配图"
                  mediaAssets={mediaAssets}
                  onMediaGenerated={onMediaGenerated}
                  buildDefaultPrompt={() =>
                    [
                      `世界观概念图：${inspectedNode.loreItem!.title}`,
                      loreCategoryLabel(inspectedNode.loreItem!.category),
                      inspectedNode.loreItem!.description || inspectedNode.loreItem!.content || "",
                    ]
                      .filter(Boolean)
                      .join("，")
                  }
                  onBoundFileId={async (nextFileId) => {
                    const l = inspectedNode.loreItem!;
                    const updated = await api.worldview.updateLore(l.id, {
                      expected_revision: l.revision,
                      title: l.title,
                      description: l.description || l.content || "",
                      category: normalizeLoreCategory(l.category),
                      status: l.status === "archived" ? "archived" : "active",
                      portrait_file_id: nextFileId,
                      profile: l.profile || {},
                    });
                    onLoreUpdated?.(updated);
                  }}
                />
              </div>
            )}

            {/* Summary Preview */}
            {(inspectedNode.character || inspectedNode.loreItem) && (
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-4">
                {inspectedNode.character
                  ? inspectedNode.character.description || inspectedNode.character.summary || "暂无人物简介"
                  : inspectedNode.loreItem!.description || inspectedNode.loreItem!.content || "暂无词条描述"}
              </p>
            )}

            {/* Core Chain / Shortest-Path Tracer */}
            {inspectedNode.degree > 0 && traceCandidateNodes.length > 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    <Route className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                    <span>关系链路追踪</span>
                  </span>
                  {traceTargetId && (
                    <button
                      type="button"
                      onClick={() => onChangeTraceTargetId("")}
                      className="text-[10.5px] text-[var(--action-primary)] hover:underline cursor-pointer"
                    >
                      清除追踪
                    </button>
                  )}
                </div>
                <select
                  aria-label="追踪目标节点"
                  value={traceTargetId}
                  onChange={(e) => onChangeTraceTargetId(e.target.value)}
                  className="h-8 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
                >
                  <option value="">选择另一节点追踪最短关系链...</option>
                  {traceCandidateNodes.map((cand) => (
                    <option key={cand.id} value={cand.id}>
                      {cand.label} ({cand.entityKind === "character" ? roleLabel(cand.roleType) : loreCategoryLabel(cand.loreCategory)})
                    </option>
                  ))}
                </select>

                {traceTargetId &&
                  (traceResult ? (
                    <div className="space-y-1.5 pt-1">
                      {traceResult.steps.map((step, i) => (
                        <div
                          key={`${step.edgeId}-${i}`}
                          className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--action-primary)]/25 bg-[var(--action-primary)]/6 px-2 py-1 text-[11px]"
                        >
                          <span className="font-semibold text-[var(--text-primary)]">{step.fromLabel}</span>
                          <ArrowRight className="w-3 h-3 text-[var(--action-primary)] shrink-0" />
                          <Badge size="sm" variant="info">
                            {step.predicate}
                          </Badge>
                          <ArrowRight className="w-3 h-3 text-[var(--action-primary)] shrink-0" />
                          <span className="font-semibold text-[var(--text-primary)]">{step.toLabel}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      当前「{inspectedNode.label}」与所选目标之间暂无连通关系路径。
                    </p>
                  ))}
              </div>
            )}

            {/* Direct Relations */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                  <Link2 className="w-3.5 h-3.5" />
                  <span>直接关联链路 ({inspectedNodeRelations.length})</span>
                </div>
                {allNodes.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => onOpenCreateRelationModal(inspectedNode.id)}
                    className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-[var(--action-primary)] hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>建立关联</span>
                  </button>
                )}
              </div>
              {inspectedNodeRelations.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-2.5 text-[11px] text-[var(--text-muted)] space-y-2">
                  <p>尚未建立任何关系连线，点击上方「建立关联」直接接入星图网络。</p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {inspectedNodeRelations.map((rel) => {
                    const isOut = rel.source === inspectedNode.id;
                    const otherId = isOut ? rel.target : rel.source;
                    const otherNode = nodeById.get(otherId);
                    return (
                      <div
                        key={rel.id}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectNode(otherId);
                              onFocusNodeOnCanvas(otherId);
                            }}
                            className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)] hover:text-[var(--action-primary)] truncate cursor-pointer"
                          >
                            {otherNode && renderNodeAvatarMini(otherNode, "w-5 h-5")}
                            <span className="truncate">{otherNode?.label || otherId.slice(0, 6)}</span>
                          </button>
                          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
                            强度 {rel.weight}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                          <span>{isOut ? "主动 ·" : "被动 ·"}</span>
                          <button
                            type="button"
                            onClick={() => onSelectEdge(rel.id)}
                            className="hover:underline cursor-pointer truncate font-medium"
                            style={{ color: edgeSemanticAccent(rel.semantic) }}
                          >
                            {rel.predicate}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Two-Hop Indirect Chains */}
            {twoHopChains.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                  <Share2 className="w-3.5 h-3.5" />
                  <span>二度间接链路 ({twoHopChains.length})</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {twoHopChains.map((hop) => (
                    <button
                      key={`hop2-${hop.targetNode.id}`}
                      type="button"
                      title={`${inspectedNode.label}（${hop.firstPredicate}）→ ${hop.bridgeNode.label}（${hop.secondPredicate}）→ ${hop.targetNode.label}`}
                      onClick={() => onChangeTraceTargetId(hop.targetNode.id)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] transition-colors cursor-pointer",
                        traceTargetId === hop.targetNode.id
                          ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                          : "border-[var(--border-subtle)] bg-[var(--bg-paper)]/70 text-[var(--text-primary)] hover:border-[var(--action-primary)]/60"
                      )}
                    >
                      {renderNodeAvatarMini(hop.targetNode, "w-4 h-4")}
                      <span className="truncate max-w-[90px]">{hop.targetNode.label}</span>
                      <span className="text-[9.5px] text-[var(--text-muted)]">
                        经 {hop.bridgeNode.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {inspectedEdge && !inspectedNode && (
        <>
          <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-4 py-3">
            <div className="flex items-center gap-1.5 min-w-0">
              <GitFork className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
              <h3 className="truncate text-sm font-bold text-[var(--text-primary)]">
                关系链路详情
              </h3>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {inspectedEdge.relation && (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() => onSelectCenter({ kind: "relation", id: inspectedEdge.id })}
                  className="h-7 px-2.5 text-[11px]"
                >
                  编辑关系
                </Button>
              )}
              <button
                type="button"
                aria-label="关闭检视面板"
                onClick={() => onSelectEdge(null)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4 select-text">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/70 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                {(() => {
                  const s = nodeById.get(inspectedEdge.source);
                  const t = nodeById.get(inspectedEdge.target);
                  return (
                    <>
                      <button
                        type="button"
                        onClick={() => s && onSelectNode(s.id)}
                        className="flex items-center gap-1.5 min-w-0 font-semibold text-xs text-[var(--text-primary)] hover:text-[var(--action-primary)] cursor-pointer"
                      >
                        {s && renderNodeAvatarMini(s, "w-7 h-7")}
                        <span className="truncate">{s?.label || inspectedEdge.source.slice(0, 6)}</span>
                      </button>
                      <ArrowRight className="w-3.5 h-3.5 text-[var(--action-primary)] shrink-0" />
                      <button
                        type="button"
                        onClick={() => t && onSelectNode(t.id)}
                        className="flex items-center gap-1.5 min-w-0 font-semibold text-xs text-[var(--text-primary)] hover:text-[var(--action-primary)] cursor-pointer"
                      >
                        {t && renderNodeAvatarMini(t, "w-7 h-7")}
                        <span className="truncate">{t?.label || inspectedEdge.target.slice(0, 6)}</span>
                      </button>
                    </>
                  );
                })()}
              </div>
              <div className="flex items-center justify-between gap-2">
                <Badge size="sm" variant="info">
                  {inspectedEdge.predicate}
                </Badge>
                <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  羁绊强度 {inspectedEdge.weight} / 100
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--action-primary)]"
                  style={{ width: `${Math.max(4, Math.min(100, inspectedEdge.weight))}%` }}
                />
              </div>
            </div>

            <p className="text-xs text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap">
              {inspectedEdge.description || "暂无关系脉络补充说明，点击右上角「编辑关系」补充背景故事。"}
            </p>
          </div>
        </>
      )}
    </aside>
  );
}

export interface WorldviewGraphCreateRelationModalProps {
  open: boolean;
  creatingRel: boolean;
  allNodes: GraphNodeItem[];
  createSubjectId: string;
  onChangeCreateSubjectId: (id: string) => void;
  createObjectId: string;
  onChangeCreateObjectId: (id: string) => void;
  createPredicate: string;
  onChangeCreatePredicate: (val: string) => void;
  createWeight: string;
  onChangeCreateWeight: (val: string) => void;
  createDesc: string;
  onChangeCreateDesc: (val: string) => void;
  onClose: () => void;
  onSubmit: () => void | Promise<void>;
}

export function WorldviewGraphCreateRelationModal({
  open,
  creatingRel,
  allNodes,
  createSubjectId,
  onChangeCreateSubjectId,
  createObjectId,
  onChangeCreateObjectId,
  createPredicate,
  onChangeCreatePredicate,
  createWeight,
  onChangeCreateWeight,
  createDesc,
  onChangeCreateDesc,
  onClose,
  onSubmit,
}: WorldviewGraphCreateRelationModalProps) {
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!creatingRel) onClose();
      }}
      title="在星图网络中新增关系链路"
      maxWidth="md"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="ghost" disabled={creatingRel} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={creatingRel}
            disabled={
              !createSubjectId ||
              !createObjectId ||
              createSubjectId === createObjectId ||
              !createPredicate.trim()
            }
            onClick={() => void onSubmit()}
          >
            创建关系链路
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">主体实体</label>
            <select
              value={createSubjectId}
              onChange={(e) => onChangeCreateSubjectId(e.target.value)}
              className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
            >
              {allNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  [{n.entityKind === "character" ? "角色" : "设定"}] {n.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">客体实体</label>
            <select
              value={createObjectId}
              onChange={(e) => onChangeCreateObjectId(e.target.value)}
              className="h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--action-primary)]"
            >
              {allNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  [{n.entityKind === "character" ? "角色" : "设定"}] {n.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2 space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">关系谓词 *</label>
            <Input
              value={createPredicate}
              onChange={(e) => onChangeCreatePredicate(e.target.value)}
              placeholder="如：重构解析、研造使用、掌管坐镇、宿敌"
            />
            <div className="flex flex-wrap gap-1">
              {GRAPH_PREDICATE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChangeCreatePredicate(preset)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer",
                    createPredicate === preset
                      ? "border-[var(--action-primary)] bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--action-primary)]/50"
                  )}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--text-secondary)]">羁绊强度 (0-100)</label>
            <Input
              type="number"
              min={0}
              max={100}
              value={createWeight}
              onChange={(e) => onChangeCreateWeight(e.target.value)}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-[var(--text-secondary)]">关系背景与脉络说明</label>
          <Textarea
            rows={3}
            value={createDesc}
            onChange={(e) => onChangeCreateDesc(e.target.value)}
            placeholder="简述双方因果联系、冲突张力或设定关联..."
          />
        </div>
      </div>
    </Modal>
  );
}
