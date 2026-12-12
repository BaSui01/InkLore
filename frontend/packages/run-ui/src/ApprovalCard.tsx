import { useEffect, useMemo, useRef, useState } from "react";
import { type AgentApproval, type ApprovalDecisionInput, type ToolGuardDecidedPayload, isApiError, isNetworkError } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { Button, ErrorPresenter } from "@inklore/ui";

const HIDDEN_TECH_FIELDS = new Set([
  "novel_id",
  "chapter_id",
  "volume_id",
  "node_id",
  "parent_id",
  "doc_id",
  "entity_id",
  "relation_id",
  "subject_id",
  "object_id",
  "clue_id",
  "sub_node_id",
  "planned_reveal_node_id",
  "planted_node_id",
  "expected_revision",
  "source_revision",
  "revision",
  "world_revision",
  "tool_key",
  "invocation_id",
  "agent_key",
  "target_resource_id",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TranslateFn = (key: string, ...args: Array<string | number>) => string;

function translateOrFallback(t: TranslateFn, key: string, fallback: string): string {
  const value = t(key);
  return value && value !== key ? value : fallback;
}

type SideEffectTone = "neutral" | "warning" | "info" | "danger";

interface SideEffectMeta {
  labelKey:
    | "agentApproval.sideEffect.read_only"
    | "agentApproval.sideEffect.transactional"
    | "agentApproval.sideEffect.external"
    | "agentApproval.sideEffect.destructive";
  tone: SideEffectTone;
}

const SIDE_EFFECT_META: Record<AgentApproval["side_effect"], SideEffectMeta> = {
  read_only: { labelKey: "agentApproval.sideEffect.read_only", tone: "neutral" },
  transactional: { labelKey: "agentApproval.sideEffect.transactional", tone: "warning" },
  external: { labelKey: "agentApproval.sideEffect.external", tone: "info" },
};

const DESTRUCTIVE_META: SideEffectMeta = {
  labelKey: "agentApproval.sideEffect.destructive",
  tone: "danger",
};

const TONE_CLASSES: Record<SideEffectTone, { pill: string; dot: string }> = {
  neutral: {
    pill: "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
    dot: "bg-[var(--action-primary)]",
  },
  warning: {
    pill: "border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] text-[var(--status-warning)]",
    dot: "bg-[var(--status-warning)]",
  },
  info: {
    pill: "border-[var(--status-info)]/30 bg-[var(--status-info-bg)] text-[var(--status-info)]",
    dot: "bg-[var(--status-info)]",
  },
  danger: {
    pill: "border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] text-[var(--status-danger)]",
    dot: "bg-[var(--status-danger)]",
  },
};

function resolveSideEffectMeta(approval: AgentApproval, rawAction: string | null): SideEffectMeta {
  const normalizedAction = rawAction?.trim().toLowerCase() ?? "";
  if (
    normalizedAction === "delete" ||
    normalizedAction === "remove" ||
    normalizedAction === "delete_relation" ||
    approval.tool_key === "novel_chapter_delete"
  ) {
    return DESTRUCTIVE_META;
  }
  return SIDE_EFFECT_META[approval.side_effect];
}

function formatExpiryInfo(iso: string, nowMs: number, t: TranslateFn): { text: string; urgent: boolean } {
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return { text: iso, urgent: false };
  const diffSec = Math.max(0, Math.round((target - nowMs) / 1000));
  if (diffSec === 0) return { text: t("agentApproval.expired"), urgent: true };
  if (diffSec < 60) return { text: t("agentApproval.expiresInSeconds", diffSec), urgent: true };
  const mins = Math.ceil(diffSec / 60);
  return { text: t("agentApproval.expiresInMinutes", mins), urgent: mins <= 3 };
}

function formatArgValue(key: string, value: unknown, t: TranslateFn): string {
  if (typeof value === "string") {
    const clean = value.trim();
    if (key === "content" && clean.length > 120) {
      return `${clean.slice(0, 120)}... (${t("agentApproval.contentTotalWords", clean.length)})`;
    }
    return clean.length > 140 ? `${clean.slice(0, 140)}...` : clean;
  }
  if (typeof value === "boolean") {
    return value ? t("agentApproval.booleanYes") : t("agentApproval.booleanNo");
  }
  if (typeof value === "number") {
    return key === "target_words" ? value.toLocaleString() : String(value);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string" || typeof item === "number")) {
    const joined = value.join(" / ");
    return joined.length > 100 ? `${joined.slice(0, 100)}...` : joined;
  }
  const serialized = JSON.stringify(value);
  return serialized.length > 100 ? `${serialized.slice(0, 100)}...` : serialized;
}

function parseApprovalArgs(
  rawJson: string,
  t: TranslateFn
): {
  rawAction: string | null;
  actionLabel: string | null;
  subjectHint: string | null;
  detailRows: Array<{ key: string; label: string; value: string }>;
} {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { rawAction: null, actionLabel: null, subjectHint: null, detailRows: [] };
    }
    const obj = parsed as Record<string, unknown>;
    let rawAction: string | null = null;
    let actionLabel: string | null = null;
    const detailRows: Array<{ key: string; label: string; value: string }> = [];

    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null || v === "") continue;
      if (Array.isArray(v) && v.length === 0) continue;
      if (HIDDEN_TECH_FIELDS.has(k)) continue;
      if (typeof v === "string" && UUID_RE.test(v.trim())) continue;

      if (k === "action" && typeof v === "string") {
        const clean = v.trim();
        if (clean) {
          rawAction = clean;
          actionLabel = translateOrFallback(t, `agentAction.${clean.toLowerCase()}`, clean);
        }
        continue;
      }

      const fallbackField = k.replace(/_/g, " ");
      detailRows.push({
        key: k,
        label: translateOrFallback(t, `agentField.${k}`, fallbackField),
        value: formatArgValue(k, v, t),
      });
    }

    const subj = typeof obj.subject_name === "string" ? obj.subject_name.trim() : "";
    const pred = typeof obj.predicate === "string" ? obj.predicate.trim() : "";
    const target = typeof obj.object_name === "string" ? obj.object_name.trim() : "";
    const primaryName =
      (subj && pred && target ? `${subj} — ${pred} → ${target}` : "") ||
      (typeof obj.title === "string" && obj.title.trim()) ||
      (typeof obj.name === "string" && obj.name.trim()) ||
      (typeof obj.volume_title === "string" && obj.volume_title.trim()) ||
      (typeof obj.query === "string" && obj.query.trim()) ||
      null;

    return { rawAction, actionLabel, subjectHint: primaryName, detailRows };
  } catch {
    return { rawAction: null, actionLabel: null, subjectHint: null, detailRows: [] };
  }
}

function ShieldCheckIcon() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      aria-hidden="true"
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function RejectIcon() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

export function ApprovalCard({
  approval,
  disabled,
  sourceRevision,
  guardDecision,
  onRefresh,
  onDenied,
}: {
  approval: AgentApproval;
  disabled: boolean;
  sourceRevision: number | null;
  guardDecision?: ToolGuardDecidedPayload;
  onRefresh: () => Promise<unknown>;
  onDenied: (cause: unknown) => void;
}) {
  const { t } = useTranslation();
  const api = getApiSDK();
  const [current, setCurrent] = useState(approval);
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState(Date.now);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const lock = useRef(false);
  const intent = useRef<{ key: string; decision: "approve" | "reject"; body: ApprovalDecisionInput } | null>(null);

  useEffect(() => {
    setCurrent((value) => (approval.revision > value.revision ? approval : value));
  }, [approval]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const owner = api.getSession()?.getScope()?.userId === current.owner_user_id;
  const sourceChanged = current.source_revision !== sourceRevision;
  const closed = current.status !== "pending" || Date.parse(current.expires_at) <= now;
  const parsedArgs = useMemo(() => parseApprovalArgs(current.arguments_json, t), [current.arguments_json, t]);
  const sideEffectMeta = useMemo(
    () => resolveSideEffectMeta(current, parsedArgs.rawAction),
    [current, parsedArgs.rawAction]
  );
  const toneStyle = TONE_CLASSES[sideEffectMeta.tone];
  const expiryInfo = formatExpiryInfo(current.expires_at, now, t);

  const localizedToolTitle = useMemo(() => {
    const byKey = current.tool_key ? t(`agentTool.${current.tool_key}`) : "";
    if (byKey && byKey !== `agentTool.${current.tool_key}`) return byKey;
    if (current.tool_title && !UUID_RE.test(current.tool_title) && current.tool_title !== current.tool_key) {
      return current.tool_title;
    }
    return t("agentTool.fallback");
  }, [current.tool_key, current.tool_title, t]);

  const previewRow = useMemo(
    () =>
      parsedArgs.detailRows.find((r) => r.key === "reason" || r.key === "description" || r.key === "summary" || r.key === "content") ??
      null,
    [parsedArgs.detailRows]
  );

  const refresh = async () => {
    const fresh = await api.agent.getApproval(current.id);
    setCurrent(fresh);
    if (fresh.status !== "pending") {
      intent.current = null;
      setUnknown(false);
    }
    await onRefresh();
  };

  const decide = async (decision: "approve" | "reject") => {
    if (lock.current || disabled || !owner || closed || sourceChanged) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    if (!intent.current) {
      intent.current = {
        key: crypto.randomUUID(),
        decision,
        body: {
          expected_revision: current.revision,
          arguments_hash: current.arguments_hash,
          source_revision: current.source_revision,
        },
      };
    }
    try {
      const value = await api.agent.decideApproval(
        current.id,
        intent.current.decision,
        intent.current.body,
        intent.current.key
      );
      setCurrent(value);
      intent.current = null;
      setUnknown(false);
      await onRefresh();
    } catch (cause) {
      setError(cause);
      if (isApiError(cause) && [401, 403, 404].includes(cause.httpStatus)) {
        onDenied(cause);
        return;
      }
      const uncertain =
        isNetworkError(cause) ||
        (isApiError(cause) && (cause.httpStatus >= 500 || cause.code === "platform.operation_in_progress"));
      setUnknown(uncertain && !!intent.current);
      if (!uncertain) intent.current = null;
      if (isApiError(cause) && cause.httpStatus === 409 && !uncertain) {
        try {
          await refresh();
        } catch (freshError) {
          setError(freshError);
          if (isApiError(freshError) && [401, 403, 404].includes(freshError.httpStatus)) onDenied(freshError);
        }
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return (
    <section
      aria-label={t("agentApproval.title")}
      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-2.5 text-xs break-words space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--status-warning-bg)] text-[var(--status-warning)]">
            <ShieldCheckIcon />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--text-primary)]">{localizedToolTitle}</span>
              {parsedArgs.actionLabel ? (
                <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                  {parsedArgs.actionLabel}
                </span>
              ) : null}
              {parsedArgs.subjectHint ? (
                <span className="truncate font-medium text-[var(--action-primary)] max-w-[220px]">
                  「{parsedArgs.subjectHint}」
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${toneStyle.pill}`}
          >
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${toneStyle.dot}`} />
            {t(sideEffectMeta.labelKey)}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium tabular-nums ${
              expiryInfo.urgent
                ? "border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            <ClockIcon />
            {expiryInfo.text}
          </span>
        </div>
      </div>

      {previewRow ? (
        <p className="line-clamp-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
          <span className="font-medium text-[var(--text-muted)]">{previewRow.label}：</span>
          {previewRow.value}
        </p>
      ) : parsedArgs.detailRows.length === 0 ? (
        <p className="text-[11px] text-[var(--text-muted)]">
          {parsedArgs.actionLabel
            ? t("agentApproval.actionOnlyParams", parsedArgs.actionLabel)
            : t("agentApproval.noParams")}
        </p>
      ) : null}

      {detailsOpen && parsedArgs.detailRows.length > 0 ? (
        <dl className="max-h-72 space-y-1 overflow-y-auto border-t border-[var(--border-subtle)]/75 pt-2 pr-1 text-[11px]">
          {parsedArgs.detailRows.map((row) => (
            <div key={row.key} className="flex flex-wrap items-baseline gap-x-2">
              <dt className="shrink-0 font-medium text-[var(--text-muted)]">{row.label}:</dt>
              <dd className="min-w-0 flex-1 text-[var(--text-primary)]">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {guardDecision?.reason && (guardDecision.source === "guard_fallback" || guardDecision.verdict === "require_human") ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--status-warning)]/25 bg-[var(--status-warning-bg)]/65 px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]"
        >
          <span className="shrink-0 rounded-full border border-[var(--status-warning)]/30 bg-[var(--bg-canvas)]/70 px-1.5 py-0 text-[10px] font-medium text-[var(--status-warning)]">
            AI 代审已转人工
          </span>
          <span>{guardDecision.reason}</span>
        </div>
      ) : null}

      {sourceChanged && (
        <p role="alert" className="text-[11px] font-medium text-[var(--status-danger)]">
          {t("agentQuestion.sourceChanged")}
        </p>
      )}

      {closed ? (
        <p role="status" className="border-t border-[var(--border-subtle)]/65 pt-2 text-[11px] text-[var(--text-muted)]">
          {t("agentApproval.closed")}
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/65 pt-2">
          <div>
            {parsedArgs.detailRows.length > 0 ? (
              <button
                type="button"
                onClick={() => setDetailsOpen((v) => !v)}
                className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--action-primary)] cursor-pointer"
              >
                {detailsOpen
                  ? t("agentApproval.detailsHide")
                  : t("agentApproval.detailsShow", parsedArgs.detailRows.length)}
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {unknown ? (
              <Button size="sm" variant="primary" disabled={disabled || busy} onClick={() => void decide(intent.current!.decision)}>
                {t("agentQuestion.retry")}
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled || busy || !owner || sourceChanged}
                  icon={<RejectIcon />}
                  className="hover:border-[var(--status-danger)]/45 hover:bg-[var(--status-danger-bg)]/45 hover:text-[var(--status-danger)]"
                  onClick={() => void decide("reject")}
                >
                  {t("agentApproval.reject")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy}
                  disabled={disabled || !owner || sourceChanged}
                  icon={<CheckIcon />}
                  onClick={() => void decide("approve")}
                >
                  {t("agentApproval.approve")}
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {unknown && <p role="status" className="text-[11px] text-[var(--text-muted)]">{t("agentQuestion.unknown")}</p>}
      {error != null && (
        <ErrorPresenter
          error={error}
          onRetry={() =>
            void refresh().catch((cause) => {
              setError(cause);
              if (isApiError(cause) && [401, 403, 404].includes(cause.httpStatus)) onDenied(cause);
            })
          }
        />
      )}
    </section>
  );
}
