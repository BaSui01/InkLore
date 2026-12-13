import React from "react";
import { Badge, Button, DiffView, Modal } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { AlertTriangle, Check, X } from "lucide-react";

export interface ArtifactReviewModalProps {
  open: boolean;
  originalText: string;
  suggestedText: string;
  actionTitle?: string;
  sourceRevision?: number;
  sourceHash?: string;
  artifactHash?: string;
  partial?: boolean;
  learningPreference?: boolean;
  onLearnPreference?: () => void;
  onClose: () => void;
  onAdopt: (adoptedText: string) => void;
}

export function ArtifactReviewModal({
  open,
  originalText,
  suggestedText,
  actionTitle,
  sourceRevision,
  sourceHash,
  artifactHash,
  partial = false,
  learningPreference = false,
  onLearnPreference,
  onClose,
  onAdopt,
}: ArtifactReviewModalProps) {
  const { t } = useTranslation();
  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="4xl"
      title={actionTitle || t("agentWorkbench.artifactReview")}
      subtitle={t("agentWorkbench.reviewNotice")}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose} icon={<X className="h-3.5 w-3.5" />}>
              {t("agentWorkbench.discard")}
            </Button>
            {onLearnPreference ? (
              <Button
                variant="outline"
                loading={learningPreference}
                onClick={onLearnPreference}
              >
                沉淀为文风偏好
              </Button>
            ) : null}
          </div>
          <Button
            variant="primary"
            disabled={partial}
            disabledReason={partial ? t("agentWorkbench.partialWarning") : undefined}
            onClick={() => onAdopt(suggestedText)}
            icon={<Check className="h-3.5 w-3.5" />}
          >
            {t("agentWorkbench.confirmAdopt")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div
          className={`rounded-xl border p-3.5 text-xs space-y-2 ${
            partial
              ? "border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 text-[var(--text-primary)]"
              : "border-[var(--border-decorative)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)]"
          }`}
        >
          <div className="flex items-start gap-2">
            {partial && (
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]"
                aria-hidden="true"
              />
            )}
            <p className="leading-relaxed">
              {partial ? t("agentWorkbench.partialWarning") : t("agentWorkbench.reviewNotice")}
            </p>
          </div>
          {(sourceRevision !== undefined || sourceHash || artifactHash) && (
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border-subtle)] font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
              {sourceRevision !== undefined && (
                <Badge size="sm" variant="secondary" className="font-mono tabular-nums">
                  {t("agentWorkbench.sourceRevision", sourceRevision)}
                </Badge>
              )}
              {sourceHash && (
                <span className="break-all">{t("agentWorkbench.sourceHash", sourceHash)}</span>
              )}
              {artifactHash && (
                <span className="break-all">{t("agentWorkbench.artifactHash", artifactHash)}</span>
              )}
            </div>
          )}
        </div>

        <DiffView
          left={{
            resourceId: "source",
            revision: sourceRevision || 0,
            contentHash: sourceHash || "",
            text: originalText,
            status: "loaded",
          }}
          right={{
            resourceId: "artifact",
            revision: sourceRevision || 0,
            contentHash: artifactHash || "",
            text: suggestedText,
            status: "loaded",
          }}
          leftLabel={t("agentWorkbench.sourceText")}
          rightLabel={t("agentWorkbench.proposal")}
          readOnly
        />
      </div>
    </Modal>
  );
}
