import { useEffect, useMemo, useRef, useState } from "react";
import { type AgentApproval, type ApprovalDecisionInput, isApiError, isNetworkError } from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { useTranslation } from "@inklore/i18n";
import { Button, ErrorPresenter } from "@inklore/ui";

const FIELD_LABELS: Record<string, string> = {
  action: "操作类型",
  title: "标题",
  name: "名称",
  reason: "原因说明",
  summary: "摘要",
  description: "描述",
  category: "分类",
  status: "状态",
  chapter_id: "目标章节",
  volume_id: "所属分卷",
  entity_id: "关联实体",
  relation_id: "关联关系",
  predicate: "关系谓词",
  subject_name: "主体",
  object_name: "客体",
  prompt: "生成提示词",
  query: "检索词",
  content: "正文摘录",
};

function formatExpiryLabel(iso: string, nowMs: number): string {
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return iso;
  const diffSec = Math.max(0, Math.round((target - nowMs) / 1000));
  if (diffSec === 0) return "已过期";
  if (diffSec < 60) return `剩余 ${diffSec} 秒`;
  const mins = Math.ceil(diffSec / 60);
  return `剩余 ${mins} 分钟`;
}

function summarizeParsedArgs(rawJson: string): Array<{ key: string; label: string; value: string }> {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const entries: Array<{ key: string; label: string; value: string }> = [];
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === undefined || v === null || v === "") continue;
      let formatted = "";
      if (typeof v === "string") {
        const clean = v.trim();
        if (k === "content" && clean.length > 140) {
          formatted = `${clean.slice(0, 140)}...（共 ${clean.length} 字）`;
        } else if (clean.length > 160) {
          formatted = `${clean.slice(0, 160)}...`;
        } else {
          formatted = clean;
        }
      } else if (typeof v === "number" || typeof v === "boolean") {
        formatted = String(v);
      } else {
        const serialized = JSON.stringify(v);
        formatted = serialized.length > 120 ? `${serialized.slice(0, 120)}...` : serialized;
      }
      entries.push({
        key: k,
        label: FIELD_LABELS[k] ?? k,
        value: formatted,
      });
    }
    return entries;
  } catch {
    return [];
  }
}

export function ApprovalCard({ approval, disabled, sourceRevision, onRefresh, onDenied }: {
  approval: AgentApproval; disabled: boolean; sourceRevision: number | null;
  onRefresh: () => Promise<unknown>; onDenied: (cause: unknown) => void;
}) {
  const { t } = useTranslation();
  const api = getApiSDK();
  const [current, setCurrent] = useState(approval);
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState(Date.now);
  const [showRawJson, setShowRawJson] = useState(false);
  const lock = useRef(false);
  const intent = useRef<{ key: string; decision: "approve" | "reject"; body: ApprovalDecisionInput } | null>(null);
  useEffect(() => { setCurrent(value => approval.revision > value.revision ? approval : value); }, [approval]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(timer); }, []);
  const owner = api.getSession()?.getScope()?.userId === current.owner_user_id;
  const sourceChanged = current.source_revision !== sourceRevision;
  const closed = current.status !== "pending" || Date.parse(current.expires_at) <= now;
  const parsedRows = useMemo(() => summarizeParsedArgs(current.arguments_json), [current.arguments_json]);

  const refresh = async () => {
    const fresh = await api.agent.getApproval(current.id);
    setCurrent(fresh);
    if (fresh.status !== "pending") { intent.current = null; setUnknown(false); }
    await onRefresh();
  };

  const decide = async (decision: "approve" | "reject") => {
    if (lock.current || disabled || !owner || closed || sourceChanged) return;
    lock.current = true; setBusy(true); setError(null);
    if (!intent.current) intent.current = { key: crypto.randomUUID(), decision, body: { expected_revision: current.revision, arguments_hash: current.arguments_hash, source_revision: current.source_revision } };
    try {
      const value = await api.agent.decideApproval(current.id, intent.current.decision, intent.current.body, intent.current.key);
      setCurrent(value); intent.current = null; setUnknown(false); await onRefresh();
    } catch (cause) {
      setError(cause);
      if (isApiError(cause) && [401, 403, 404].includes(cause.httpStatus)) { onDenied(cause); return; }
      const uncertain = isNetworkError(cause) || (isApiError(cause) && (cause.httpStatus >= 500 || cause.code === "platform.operation_in_progress"));
      setUnknown(uncertain && !!intent.current);
      if (!uncertain) intent.current = null;
      if (isApiError(cause) && cause.httpStatus === 409 && !uncertain) {
        try { await refresh(); } catch (freshError) { setError(freshError); if (isApiError(freshError) && [401, 403, 404].includes(freshError.httpStatus)) onDenied(freshError); }
      }
    } finally { lock.current = false; setBusy(false); }
  };

  return (
    <section
      aria-label={t("agentApproval.title")}
      className="space-y-3 rounded-xl border border-[var(--status-warning)]/55 bg-[var(--status-warning-bg)]/45 p-3.5 break-words"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-[var(--text-primary)]">{t("agentApproval.title")}</h3>
        <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10.5px] font-medium tabular-nums text-[var(--text-secondary)]">
          {formatExpiryLabel(current.expires_at, now)}
        </span>
      </div>

      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{t("agentApproval.review")}</p>

      {parsedRows.length > 0 ? (
        <dl className="grid grid-cols-1 gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-xs sm:grid-cols-2">
          {parsedRows.slice(0, 6).map((row) => (
            <div key={row.key} className={row.key === "content" || row.value.length > 48 ? "sm:col-span-2" : ""}>
              <dt className="text-[10.5px] font-semibold text-[var(--text-muted)]">{row.label}</dt>
              <dd className="mt-0.5 text-[var(--text-primary)] leading-relaxed">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-[11px] font-mono text-[var(--text-secondary)]">
          {current.arguments_json}
        </pre>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
        <span className="font-mono">
          ID {current.id.slice(0, 8)} · {current.node_id.slice(0, 8)}
        </span>
        {parsedRows.length > 0 && (
          <button
            type="button"
            onClick={() => setShowRawJson((v) => !v)}
            className="font-medium text-[var(--action-primary)] hover:underline cursor-pointer"
          >
            {showRawJson ? "收起原始参数" : "查看原始参数"}
          </button>
        )}
      </div>

      {showRawJson && parsedRows.length > 0 && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[11px] font-mono text-[var(--text-secondary)]">
          {current.arguments_json}
        </pre>
      )}

      {sourceChanged && <p role="alert" className="text-xs font-medium text-[var(--status-danger)]">{t("agentQuestion.sourceChanged")}</p>}
      {closed ? (
        <p role="status" className="text-xs font-medium text-[var(--text-muted)]">{t("agentApproval.closed")}</p>
      ) : (
        <div className="flex flex-wrap gap-2 pt-0.5">
          {unknown ? (
            <Button disabled={disabled || busy} onClick={() => void decide(intent.current!.decision)}>
              {t("agentQuestion.retry")}
            </Button>
          ) : (
            <>
              <Button size="sm" loading={busy} disabled={disabled || !owner || sourceChanged} onClick={() => void decide("approve")}>
                {t("agentApproval.approve")}
              </Button>
              <Button size="sm" variant="outline" disabled={disabled || busy || !owner || sourceChanged} onClick={() => void decide("reject")}>
                {t("agentApproval.reject")}
              </Button>
            </>
          )}
        </div>
      )}
      {unknown && <p role="status" className="text-xs text-[var(--text-muted)]">{t("agentQuestion.unknown")}</p>}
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
