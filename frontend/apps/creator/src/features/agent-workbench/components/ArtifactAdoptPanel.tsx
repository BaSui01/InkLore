import React, { useMemo, useState } from "react";
import { AlertTriangle, Check, Columns2, FileCheck2 } from "lucide-react";
import type { ArtifactView, CatalogDefinition } from "@inklore/contracts";
import { AgentAvatarIcon, Button, DiffView, computeLineDiff, type TextSnapshot, cn } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { resolveNodeTitle, type WorkbenchNodeItem } from "./agentWorkbenchHelpers";

export interface ArtifactAdoptPanelProps {
  artifacts: ArtifactView[];
  nodes: WorkbenchNodeItem[];
  definitions: CatalogDefinition[];
  chapterId: string;
  chapterRevision: number | null;
  chapterText: string;
  sourceSnapshot: string;
  sourceSelection?: { text: string; startOffset: number; endOffset: number } | null;
  onAdopt: (
    artifact: ArtifactView,
    selection: { text: string; startOffset: number; endOffset: number } | null | undefined,
    sourceSnapshot: string,
    overrideDraftText?: string
  ) => void;
}

function normalizeLf(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

/** Find unique occurrence in current chapter when offsets shifted due to concurrent author edits. */
export function resolveUniqueSelectionRelocation(
  chapterBody: string,
  selection: { text: string; startOffset: number; endOffset: number } | null | undefined
): { relocated: boolean; valid: boolean } {
  if (!selection || !selection.text) return { relocated: false, valid: false };
  const codepoints = Array.from(normalizeLf(chapterBody));
  if (codepoints.slice(selection.startOffset, selection.endOffset).join("") === selection.text) {
    return { relocated: false, valid: true };
  }
  const normalizedBody = normalizeLf(chapterBody);
  const firstIdx = normalizedBody.indexOf(selection.text);
  if (firstIdx < 0) return { relocated: false, valid: false };
  const secondIdx = normalizedBody.indexOf(selection.text, firstIdx + selection.text.length);
  if (secondIdx >= 0) return { relocated: false, valid: false };
  return { relocated: true, valid: true };
}

interface ChangeGroupSummary {
  groupIndex: number;
  preview: string;
}

export function extractChangeGroupSummaries(baseText: string, draftText: string): ChangeGroupSummary[] {
  const hunks = computeLineDiff(baseText, draftText);
  const groups: ChangeGroupSummary[] = [];
  let currentIdx = -1;
  let inChange = false;
  let sample = "";

  for (const hunk of hunks) {
    if (hunk.type === "unchanged") {
      if (inChange && currentIdx >= 0) {
        groups.push({ groupIndex: currentIdx, preview: sample.trim().slice(0, 28) });
      }
      inChange = false;
      sample = "";
    } else {
      if (!inChange) {
        currentIdx += 1;
        inChange = true;
      }
      if (!sample && hunk.line.trim()) {
        sample = hunk.line;
      }
    }
  }
  if (inChange && currentIdx >= 0) {
    groups.push({ groupIndex: currentIdx, preview: sample.trim().slice(0, 28) });
  }
  return groups;
}

export function applySelectedChangeGroups(
  baseText: string,
  draftText: string,
  acceptedGroups: Set<number>
): string {
  const hunks = computeLineDiff(baseText, draftText);
  const outLines: string[] = [];
  let groupIdx = -1;
  let inChange = false;

  for (const hunk of hunks) {
    if (hunk.type === "unchanged") {
      inChange = false;
      outLines.push(hunk.line);
      continue;
    }
    if (!inChange) {
      groupIdx += 1;
      inChange = true;
    }
    const accepted = acceptedGroups.has(groupIdx);
    if (accepted && hunk.type === "added") {
      outLines.push(hunk.line);
    } else if (!accepted && hunk.type === "removed") {
      outLines.push(hunk.line);
    }
  }

  return outLines.join("\n");
}

export const ArtifactAdoptPanel: React.FC<ArtifactAdoptPanelProps> = ({
  artifacts,
  nodes,
  definitions,
  chapterId,
  chapterRevision,
  chapterText,
  sourceSnapshot,
  sourceSelection,
  onAdopt,
}) => {
  const { t } = useTranslation();

  const adoptable = useMemo(
    () =>
      artifacts.filter(
        (art) =>
          !art.is_partial &&
          Boolean(art.text_content?.trim()) &&
          (art.kind === "chapter_draft" || art.kind === "rewrite_suggestion")
      ),
    [artifacts]
  );

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [diffOpen, setDiffOpen] = useState(false);
  const [rejectedGroups, setRejectedGroups] = useState<Record<number, boolean>>({});
  const [adoptedIds, setAdoptedIds] = useState<Record<string, boolean>>({});

  const safeIdx = Math.min(selectedIdx, Math.max(0, adoptable.length - 1));
  const activeArtifact = adoptable[safeIdx] ?? null;
  const draftText = normalizeLf(activeArtifact?.text_content ?? "");
  const effectiveSnapshot = sourceSnapshot ? normalizeLf(sourceSnapshot) : normalizeLf(chapterText);
  const currentBody = normalizeLf(chapterText);

  const producerNode = activeArtifact ? nodes.find((n) => n.id === activeArtifact.node_id) : undefined;
  const targetMatches = Boolean(activeArtifact && activeArtifact.target_resource_id === chapterId);
  const revisionMatches = Boolean(
    activeArtifact && (chapterRevision === null || activeArtifact.source_revision === chapterRevision)
  );
  const bodyMatches = currentBody === effectiveSnapshot;
  const selectionCheck = resolveUniqueSelectionRelocation(currentBody, sourceSelection);
  const canAdoptWhole = bodyMatches && revisionMatches;
  const canAdoptSelection = Boolean(sourceSelection && selectionCheck.valid && revisionMatches);
  const canAdopt = Boolean(activeArtifact && chapterId) && targetMatches && (canAdoptWhole || canAdoptSelection);

  const leftCompareText = sourceSelection ? normalizeLf(sourceSelection.text) : effectiveSnapshot;
  const changeGroups = useMemo(
    () => (activeArtifact ? extractChangeGroupSummaries(leftCompareText, draftText) : []),
    [activeArtifact, leftCompareText, draftText]
  );

  const acceptedSet = useMemo(() => {
    const next = new Set<number>();
    for (const g of changeGroups) {
      if (!rejectedGroups[g.groupIndex]) next.add(g.groupIndex);
    }
    return next;
  }, [changeGroups, rejectedGroups]);

  const partialDraftText = useMemo(() => {
    if (changeGroups.length <= 1 || acceptedSet.size === changeGroups.length) {
      return draftText;
    }
    return applySelectedChangeGroups(leftCompareText, draftText, acceptedSet);
  }, [changeGroups.length, acceptedSet, leftCompareText, draftText]);

  if (!activeArtifact) return null;

  const leftSnap: TextSnapshot = {
    resourceId: chapterId || "chapter",
    revision: activeArtifact.source_revision,
    contentHash: activeArtifact.content_hash,
    text: leftCompareText,
    status: "loaded",
  };
  const rightSnap: TextSnapshot = {
    resourceId: activeArtifact.id,
    revision: activeArtifact.source_revision,
    contentHash: activeArtifact.content_hash,
    text: draftText,
    status: "loaded",
  };

  const isAdopted = Boolean(adoptedIds[activeArtifact.id]);
  const draftCharCount = Array.from(draftText).length;
  const sources = [...new Map((activeArtifact.sources ?? [])
    .filter((source) => source.disposition !== "dropped")
    .map((source) => [`${source.source_id}/${source.source_revision}/${source.chunk_index ?? ""}`, source])).values()];

  return (
    <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3 space-y-2.5 text-xs">
      {activeArtifact.quality_status && (
        <div className="font-medium text-[var(--text-secondary)]">
          {activeArtifact.quality_status === "passed" && activeArtifact.quality_hash === activeArtifact.content_hash
            ? t("agentWorkbench.qualityPassed") : t("agentWorkbench.needsReview")}
        </div>
      )}
      {sources.length > 0 && (
        <details className="text-[var(--text-secondary)]">
          <summary className="cursor-pointer">{t("agentWorkbench.references")} ({sources.length})</summary>
          <ul className="mt-1.5 space-y-1 break-all">
            {sources.map((source) => (
              <li key={source.id}>
                {source.source_type} · {source.source_id} · v{source.source_revision}
                {source.chunk_index != null && ` · #${source.chunk_index + 1}`}
                <code className="block text-[var(--text-muted)]">SHA-256 {source.content_hash}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileCheck2 className="h-4 w-4 shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
          <span className="font-semibold text-[var(--text-primary)]">
            {t("agentWorkbench.adoptSectionTitle")}
          </span>
          <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
            {draftCharCount.toLocaleString()} 字
          </span>
        </div>

        {adoptable.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1">
            {adoptable.map((art, idx) => {
              const pNode = nodes.find((n) => n.id === art.node_id);
              const label = pNode
                ? resolveNodeTitle(pNode, definitions, undefined, idx)
                : t("agentWorkbench.adoptOptionLabel", idx + 1);
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => {
                    setSelectedIdx(idx);
                    setRejectedGroups({});
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                    idx === safeIdx
                      ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {pNode ? (
                    <AgentAvatarIcon
                      definitionKey={pNode.definition_key}
                      role={pNode.role}
                      nodeKey={pNode.node_key}
                      size={12}
                      animated={false}
                    />
                  ) : null}
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        ) : producerNode ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
            <AgentAvatarIcon
              definitionKey={producerNode.definition_key}
              role={producerNode.role}
              nodeKey={producerNode.node_key}
              size={13}
              animated={false}
            />
            <span>{resolveNodeTitle(producerNode, definitions, undefined, 0)}</span>
          </span>
        ) : null}
      </div>

      {diffOpen ? (
        <div className="space-y-2">
          {changeGroups.length > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-1.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-1">
                {changeGroups.map((grp) => {
                  const checked = !rejectedGroups[grp.groupIndex];
                  return (
                    <button
                      key={grp.groupIndex}
                      type="button"
                      title={grp.preview || undefined}
                      onClick={() =>
                        setRejectedGroups((prev) => ({
                          ...prev,
                          [grp.groupIndex]: !prev[grp.groupIndex],
                        }))
                      }
                      className={cn(
                        "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 transition-colors cursor-pointer",
                        checked
                          ? "border-[var(--action-primary)]/45 bg-[var(--action-primary)]/10 font-medium text-[var(--action-primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--text-muted)] line-through"
                      )}
                    >
                      <span>{t("agentWorkbench.adoptHunkItem", grp.groupIndex + 1)}</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setRejectedGroups({})}
                  className="text-[var(--action-primary)] hover:underline cursor-pointer"
                >
                  {t("agentWorkbench.adoptHunkAll")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const allOff: Record<number, boolean> = {};
                    for (const g of changeGroups) allOff[g.groupIndex] = true;
                    setRejectedGroups(allOff);
                  }}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {t("agentWorkbench.adoptHunkNone")}
                </button>
              </div>
            </div>
          ) : null}

          <div className="max-h-80 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)]">
            <DiffView
              left={leftSnap}
              right={rightSnap}
              leftLabel={t("agentWorkbench.adoptCurrentLabel")}
              rightLabel={t("agentWorkbench.adoptDraftLabel")}
              hideSnapshotHeader
              fullBleed
            />
          </div>
        </div>
      ) : (
        <p className="line-clamp-3 rounded-lg bg-[var(--bg-paper)]/75 px-2.5 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {draftText}
        </p>
      )}

      {selectionCheck.relocated && canAdoptSelection ? (
        <div className="rounded-lg bg-[var(--action-primary)]/10 px-2.5 py-1.5 text-[11px] text-[var(--action-primary)]">
          {t("agentWorkbench.adoptRelocatedNotice")}
        </div>
      ) : !canAdopt ? (
        <div className="flex items-start gap-1.5 rounded-lg bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t("agentWorkbench.adoptSourceStale")}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          icon={<Columns2 className="h-3.5 w-3.5" />}
          onClick={() => setDiffOpen((v) => !v)}
        >
          {diffOpen ? t("agentWorkbench.adoptHideDiff") : t("agentWorkbench.adoptCompareToggle")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={!canAdopt || (changeGroups.length > 0 && acceptedSet.size === 0)}
          icon={<Check className="h-3.5 w-3.5" />}
          onClick={() => {
            onAdopt(
              activeArtifact,
              sourceSelection,
              effectiveSnapshot,
              partialDraftText !== draftText ? partialDraftText : undefined
            );
            setAdoptedIds((prev) => ({ ...prev, [activeArtifact.id]: true }));
          }}
        >
          {changeGroups.length > 1 && acceptedSet.size < changeGroups.length
            ? t("agentWorkbench.adoptHunkSelect", acceptedSet.size, changeGroups.length)
            : (isAdopted ? "✓ " : "") + t("agentWorkbench.adoptApply")}
        </Button>
      </div>
    </section>
  );
};
