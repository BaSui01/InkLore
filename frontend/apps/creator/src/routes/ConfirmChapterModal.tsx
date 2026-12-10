import { useState, useEffect } from "react";
import { Modal, Button, Badge, ErrorPresenter, Input, useToast } from "@inklore/ui";
import { getApiSDK, reportSafeDiagnostic } from "@inklore/transport";
import type {
  Chapter,
  Character,
  ConfirmChapterResponse,
  FactProposal,
  LoreEntry,
} from "@inklore/contracts";
import { Plus, ShieldCheck, Trash2 } from "lucide-react";

export interface ConfirmChapterModalProps {
  open: boolean;
  novelId: string;
  chapter: Chapter;
  onClose: () => void;
  onSuccess: (confirmation: ConfirmChapterResponse) => void;
}

const PREDICATE_OPTIONS = [
  { value: "life_status", label: "生死状态 (life_status)" },
  { value: "realm_rank", label: "境界位阶 (realm_rank)" },
  { value: "item_status", label: "持有/器物状态 (item_status)" },
  { value: "location", label: "当前所在位置 (location)" },
  { value: "relationship", label: "关系变化 (relationship)" },
  { value: "custom", label: "自定义事实 (custom)" },
];

export function ConfirmChapterModal({
  open,
  novelId,
  chapter,
  onClose,
  onSuccess,
}: ConfirmChapterModalProps) {
  const api = getApiSDK();
  const toast = useToast();

  const [loading, setLoading] = useState(false);
  const [worldRevision, setWorldRevision] = useState<number | null>(null);
  const [fetchingRevision, setFetchingRevision] = useState(false);
  const [confirmError, setConfirmError] = useState<unknown>(null);

  const [subjects, setSubjects] = useState<Array<{ id: string; label: string }>>([]);
  const [proposals, setProposals] = useState<FactProposal[]>([]);

  // Draft proposal builder state
  const [subjectId, setSubjectId] = useState("");
  const [predicate, setPredicate] = useState("custom");
  const [factKey, setFactKey] = useState("");
  const [textValue, setTextValue] = useState("");
  const [resolution, setResolution] = useState<FactProposal["resolution"]>("none");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!open || !novelId) {
      setWorldRevision(null);
      setConfirmError(null);
      setProposals([]);
      return;
    }
    let active = true;
    setFetchingRevision(true);
    setConfirmError(null);

    Promise.all([
      api.worldview.getWorldRevision(novelId),
      api.worldview.listCharacters(novelId, 100).catch(() => [] as Character[]),
      api.worldview.listLore(novelId, 100).catch(() => [] as LoreEntry[]),
    ])
      .then(([revRes, chars, lore]) => {
        if (!active) return;
        setWorldRevision(revRes.revision);
        const list = [
          ...chars.map((c) => ({ id: c.id, label: `[角色] ${c.name}` })),
          ...lore.map((l) => ({ id: l.id, label: `[设定] ${l.title}` })),
        ];
        setSubjects(list);
        if (list.length > 0) {
          setSubjectId((prev) => prev || list[0].id);
        }
      })
      .catch((err) => {
        if (!active) return;
        reportSafeDiagnostic("creator.confirm_fetch_world_rev_failed", err);
        setConfirmError(err);
      })
      .finally(() => {
        if (active) setFetchingRevision(false);
      });

    return () => {
      active = false;
    };
  }, [open, novelId]);

  const handleAddProposal = () => {
    if (!subjectId || !factKey.trim() || !textValue.trim()) return;
    setProposals((prev) => [
      ...prev,
      {
        subject_id: subjectId,
        predicate,
        fact_key: factKey.trim(),
        value: { kind: "text", text_value: textValue.trim() },
        action: "assert",
        target_event_id: null,
        resolution,
        reason: reason.trim() || null,
      },
    ]);
    setFactKey("");
    setTextValue("");
    setReason("");
  };

  const handleConfirm = async () => {
    if (!chapter || worldRevision === null) return;
    setLoading(true);
    setConfirmError(null);
    try {
      const res = await api.content.confirmChapter(chapter.id, {
        expected_revision: chapter.revision,
        expected_world_revision: worldRevision,
        fact_proposals: proposals,
      });
      toast.success("章节已定稿并写入世界观事实账本");
      onSuccess(res);
      onClose();
    } catch (err) {
      reportSafeDiagnostic("creator.confirm_chapter_failed", err);
      setConfirmError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!loading) onClose();
      }}
      title="确认本章正文 (Chapter Confirmation)"
      maxWidth="lg"
      footer={
        <div className="flex items-center justify-between w-full gap-2">
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={loading}
            disabled={fetchingRevision || worldRevision === null}
            disabledReason={
              fetchingRevision
                ? "正在获取最新世界观版本"
                : worldRevision === null
                  ? "世界观版本不可用，请重试"
                  : undefined
            }
            onClick={handleConfirm}
            icon={<ShieldCheck className="w-3.5 h-3.5" />}
          >
            确认入账并定稿 ({proposals.length} 条事实)
          </Button>
        </div>
      }
    >
      <div className="space-y-4 max-h-[65vh] overflow-y-auto p-0.5 text-xs">
        <div className="p-3.5 rounded-xl bg-[var(--status-warning)]/10 border border-[var(--status-warning)]/30 space-y-2">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <ShieldCheck className="w-4 h-4 text-[var(--status-warning)] shrink-0" />
            <span>跨域事务：确认正文与事实落账</span>
          </div>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            确认操作将在同一原子事务中锁定章节正文快照，将状态迁移至{" "}
            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)] border border-[var(--border-subtle)]">
              confirmed
            </code>
            ，并将下方确认的设定事实提案原子提交至世界观事实账本。
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40">
            <span className="text-[var(--text-secondary)]">章节标题</span>
            <span className="font-semibold text-[var(--text-primary)] truncate max-w-[60%] text-right">
              {chapter.title}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40">
            <span className="text-[var(--text-secondary)]">期望章节修订号 (expected_revision)</span>
            <Badge size="sm" variant="info" className="font-mono tabular-nums">
              rev.{chapter.revision}
            </Badge>
          </div>
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)]/40">
            <span className="text-[var(--text-secondary)]">世界观账本版本 (expected_world_revision)</span>
            {fetchingRevision ? (
              <Badge size="sm" variant="secondary">
                读取中...
              </Badge>
            ) : worldRevision !== null ? (
              <Badge size="sm" variant="success" className="font-mono tabular-nums">
                rev.{worldRevision}
              </Badge>
            ) : (
              <Badge size="sm" variant="danger">
                不可用
              </Badge>
            )}
          </div>
        </div>

        {/* Author-reviewed Fact Proposals */}
        <div className="rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--text-primary)]">
              本章确立事实提案（可选，提交后写入账本）
            </span>
            <Badge size="sm" variant="secondary" className="tabular-nums">
              {proposals.length} 条待入账
            </Badge>
          </div>

          {proposals.length > 0 && (
            <div className="space-y-1.5">
              {proposals.map((fp, idx) => {
                const subj = subjects.find((s) => s.id === fp.subject_id)?.label ?? fp.subject_id.slice(0, 8);
                return (
                  <div
                    key={`${fp.subject_id}-${fp.fact_key}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-semibold text-[var(--text-primary)]">{subj}</span>
                      <span className="mx-1.5 text-[var(--text-muted)]">·</span>
                      <span className="font-mono text-[var(--action-primary)]">{fp.fact_key}</span>
                      <span className="mx-1.5 text-[var(--text-muted)]">=</span>
                      <span className="text-[var(--text-primary)]">{fp.value?.text_value}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setProposals((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-[var(--status-danger)] hover:opacity-80 p-1 shrink-0"
                      aria-label="移除事实提案"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {subjects.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <select
                value={subjectId}
                onChange={(e) => setSubjectId(e.target.value)}
                className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
              >
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
              <select
                value={predicate}
                onChange={(e) => setPredicate(e.target.value)}
                className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
              >
                {PREDICATE_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <Input
                value={factKey}
                onChange={(e) => setFactKey(e.target.value)}
                placeholder="事实键（如：境界、持有法宝）"
                className="h-8 text-xs"
              />
              <Input
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                placeholder="确立的新事实内容"
                className="h-8 text-xs"
              />
              <select
                value={resolution}
                onChange={(e) => setResolution(e.target.value as FactProposal["resolution"])}
                className="h-8 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
              >
                <option value="none">常规新增 (none)</option>
                <option value="correction">勘误覆盖 (correction)</option>
                <option value="retcon">设定追溯修订 (retcon)</option>
              </select>
              <div className="flex items-center gap-1.5">
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="备注依据（可选）"
                  className="h-8 text-xs flex-1"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!subjectId || !factKey.trim() || !textValue.trim()}
                  onClick={handleAddProposal}
                  icon={<Plus className="w-3.5 h-3.5" />}
                >
                  添加
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-[var(--text-muted)]">
              当前作品尚无角色或设定条目，可直接确认定稿，或在「设定与图谱」中创建后补充事实账本。
            </p>
          )}
        </div>

        {confirmError != null && (
          <div className="pt-1">
            <ErrorPresenter
              error={confirmError}
              context={{ operationLabel: "章节确认事务" }}
              onRetry={worldRevision !== null ? handleConfirm : undefined}
            />
          </div>
        )}
      </div>
    </Modal>
  );
}
