import { useCallback, useEffect, useState } from "react";
import { Archive, FileText, Plus, RefreshCw, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import type {
  InspirationAnalysis,
  InspirationAsset,
  InspirationCard,
  InspirationReport,
  InspirationStyle,
} from "@inklore/contracts";
import { getApiSDK } from "@inklore/transport";
import { Badge, Button, Card, ErrorPresenter, Input, Textarea, useToast } from "@inklore/ui";

export interface InspirationPanelProps {
  novelId?: string;
}

export function InspirationPanel({ novelId }: InspirationPanelProps) {
  const api = getApiSDK();
  const toast = useToast();

  const [assets, setAssets] = useState<InspirationAsset[]>([]);
  const [analyses, setAnalyses] = useState<InspirationAnalysis[]>([]);
  const [cards, setCards] = useState<InspirationCard[]>([]);
  const [styles, setStyles] = useState<InspirationStyle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  // Asset creation form
  const [assetTitle, setAssetTitle] = useState("");
  const [assetAuthor, setAssetAuthor] = useState("");
  const [assetRightsStatus, setAssetRightsStatus] = useState<"owned" | "licensed" | "public_domain" | "unknown">("owned");
  const [assetSourceNote, setAssetSourceNote] = useState("作者自有参考样本");
  const [assetText, setAssetText] = useState("");
  const [creatingAsset, setCreatingAsset] = useState(false);

  // Analysis creation form
  const [selectedAssetId, setSelectedAssetId] = useState("");
  const [analysisKind, setAnalysisKind] = useState<"deconstruction" | "style" | "ideas">("style");
  const [analysisBrief, setAnalysisBrief] = useState("");
  const [runningAnalysis, setRunningAnalysis] = useState(false);
  const [activeReport, setActiveReport] = useState<InspirationReport | null>(null);

  // Manual card creation
  const [cardTitle, setCardTitle] = useState("");
  const [cardCategory, setCardCategory] = useState<"opening" | "conflict" | "twist" | "cliffhanger" | "setting">("opening");
  const [cardBody, setCardBody] = useState("");
  const [savingCard, setSavingCard] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [a, an, c, s] = await Promise.all([
        api.inspiration.listAssets(50),
        api.inspiration.listAnalyses(50),
        api.inspiration.listCards(50),
        api.inspiration.listStyles(50),
      ]);
      setAssets(a);
      setAnalyses(an);
      setCards(c);
      setStyles(s);
      if (a.length > 0 && !selectedAssetId) {
        setSelectedAssetId(a[0].id);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [api, selectedAssetId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateAsset = async () => {
    const trimmedSourceNote = assetSourceNote.trim();
    if (!assetTitle.trim() || !assetText.trim() || !trimmedSourceNote || creatingAsset) return;
    setCreatingAsset(true);
    setError(null);
    try {
      const created = await api.inspiration.createAsset({
        title: assetTitle.trim(),
        source_kind: "paste",
        paste_text: assetText.trim(),
        author: assetAuthor.trim() || undefined,
        source_note: trimmedSourceNote,
        rights_status: assetRightsStatus,
      });
      setAssets((prev) => [created, ...prev]);
      setSelectedAssetId(created.id);
      setAssetTitle("");
      setAssetAuthor("");
      setAssetText("");
      toast.success("已录入拆书参考样章");
    } catch (err) {
      setError(err);
    } finally {
      setCreatingAsset(false);
    }
  };

  const handleDeleteAsset = async (asset: InspirationAsset) => {
    try {
      await api.inspiration.deleteAsset(asset.id, asset.revision);
      setAssets((prev) => prev.filter((a) => a.id !== asset.id));
      toast.success("已移除拆书样本");
    } catch (err) {
      setError(err);
    }
  };

  const handleCreateAnalysis = async () => {
    const asset = assets.find((a) => a.id === selectedAssetId);
    if (!analysisBrief.trim() || runningAnalysis) return;
    if (analysisKind !== "ideas" && !asset) {
      setError(new Error("文风与整章拆解分析必须绑定已录入的参考样本"));
      return;
    }
    setRunningAnalysis(true);
    setError(null);
    try {
      const created = await api.inspiration.createAnalysis({
        kind: analysisKind,
        ...(asset ? { asset_id: asset.id, asset_revision: asset.revision } : {}),
        ...(novelId ? { novel_id: novelId } : {}),
        brief: analysisBrief.trim(),
      });
      setAnalyses((prev) => [created, ...prev]);
      setAnalysisBrief("");
      toast.success("拆书分析任务已创建");
    } catch (err) {
      setError(err);
    } finally {
      setRunningAnalysis(false);
    }
  };

  const handleViewReport = async (analysisId: string) => {
    setError(null);
    try {
      const rep = await api.inspiration.getAnalysisReport(analysisId);
      setActiveReport(rep);
    } catch (err) {
      setError(err);
    }
  };

  const handleCreateCard = async () => {
    if (!cardTitle.trim() || !cardBody.trim() || savingCard) return;
    setSavingCard(true);
    setError(null);
    try {
      const created = await api.inspiration.createCard({
        ...(novelId ? { novel_id: novelId } : {}),
        title: cardTitle.trim(),
        category: cardCategory,
        body: cardBody.trim(),
        source_kind: "original",
      });
      setCards((prev) => [created, ...prev]);
      setCardTitle("");
      setCardBody("");
      toast.success("灵感技法卡已保存");
    } catch (err) {
      setError(err);
    } finally {
      setSavingCard(false);
    }
  };

  const handleCardState = async (card: InspirationCard, nextState: "suggested" | "archived") => {
    try {
      const updated = await api.inspiration.setCardState(card.id, {
        expected_revision: card.revision,
        state: nextState,
      });
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      toast.success(nextState === "suggested" ? "已恢复灵感卡片为待采纳状态" : "已归档该灵感卡片");
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-5 bg-[var(--bg-canvas)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-[var(--text-secondary)]">
          录入参考样本、发起文风/节奏/爽点拆书分析，并将沉淀出的技法卡采纳给写手代理复用。
        </div>
        <Button
          size="sm"
          variant="outline"
          loading={loading}
          icon={<RefreshCw className="w-3.5 h-3.5" />}
          onClick={() => void loadAll()}
        >
          刷新
        </Button>
      </div>

      {error != null && <ErrorPresenter error={error} variant="inline" />}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Assets + Analysis Launcher */}
        <Card className="p-4 space-y-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <FileText className="w-4 h-4 text-[var(--action-primary)]" />
            <span>参考样本 ({assets.length})</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input
              value={assetTitle}
              onChange={(e) => setAssetTitle(e.target.value)}
              placeholder="样章标题（如：诡秘第一章）"
            />
            <Input
              value={assetAuthor}
              onChange={(e) => setAssetAuthor(e.target.value)}
              placeholder="原作者（可选）"
            />
            <select
              value={assetRightsStatus}
              onChange={(e) => setAssetRightsStatus(e.target.value as typeof assetRightsStatus)}
              className="h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 text-xs"
            >
              <option value="owned">版权归属：原创自有</option>
              <option value="licensed">版权归属：已获授权</option>
              <option value="public_domain">版权归属：公有领域</option>
              <option value="unknown">版权归属：待确认</option>
            </select>
            <Input
              value={assetSourceNote}
              onChange={(e) => setAssetSourceNote(e.target.value)}
              placeholder="来源说明（必填，如：自有草稿 / 授权节选）"
            />
          </div>
          <Textarea
            rows={3}
            value={assetText}
            onChange={(e) => setAssetText(e.target.value)}
            placeholder="粘贴参考文本片段用于文风/开篇节奏拆解..."
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              loading={creatingAsset}
              disabled={!assetTitle.trim() || !assetText.trim() || !assetSourceNote.trim()}
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={() => void handleCreateAsset()}
            >
              录入样本
            </Button>
          </div>

          {assets.length > 0 && (
            <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] max-h-44 overflow-y-auto">
              {assets.map((asset) => (
                <div key={asset.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--text-primary)] truncate">{asset.title}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {asset.author || "未署名"} · {asset.codepoint_count.toLocaleString()} 字
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteAsset(asset)}
                    className="p-1 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                    aria-label="删除样本"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Analysis Launcher */}
          <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Sparkles className="w-3.5 h-3.5 text-[var(--action-primary)]" />
              <span>发起拆书分析 ({analyses.length})</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={selectedAssetId}
                onChange={(e) => setSelectedAssetId(e.target.value)}
                className="h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 text-xs"
              >
                <option value="">不绑定特定样本</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title}
                  </option>
                ))}
              </select>
              <select
                value={analysisKind}
                onChange={(e) => setAnalysisKind(e.target.value as typeof analysisKind)}
                className="h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 text-xs"
              >
                <option value="style">文风与句式拆解</option>
                <option value="deconstruction">结构与冲突拆解</option>
                <option value="ideas">脑洞发散提案</option>
              </select>
            </div>
            <div className="flex gap-2">
              <Input
                value={analysisBrief}
                onChange={(e) => setAnalysisBrief(e.target.value)}
                placeholder="分析聚焦重点（如：提炼人物对话停顿与氛围描写技法）"
                className="flex-1"
              />
              <Button
                size="sm"
                variant="outline"
                loading={runningAnalysis}
                disabled={!analysisBrief.trim() || (analysisKind !== "ideas" && !selectedAssetId)}
                onClick={() => void handleCreateAnalysis()}
              >
                发起分析
              </Button>
            </div>

            {analyses.length > 0 && (
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {analyses.map((an) => (
                  <div
                    key={an.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 truncate">
                      <Badge size="sm" variant="secondary" className="mr-1.5">
                        {an.kind}
                      </Badge>
                      <span className="text-[var(--text-primary)]">{an.brief}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Badge size="sm" variant={an.state === "succeeded" ? "success" : "default"}>
                        {an.state}
                      </Badge>
                      {an.state === "succeeded" && (
                        <Button size="sm" variant="ghost" onClick={() => void handleViewReport(an.id)}>
                          查看报告
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {activeReport && (
              <div className="rounded-xl border border-[var(--action-primary)]/30 bg-[var(--bg-paper)] p-3 text-xs space-y-1.5">
                <div className="font-semibold text-[var(--text-primary)]">拆书报告摘要</div>
                <p className="text-[var(--text-secondary)] whitespace-pre-wrap">{activeReport.summary}</p>
              </div>
            )}
          </div>
        </Card>

        {/* Inspiration Cards & Style Profiles */}
        <Card className="p-4 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-[var(--text-primary)]">
              技法卡片与采纳 ({cards.length}) · 文风档案 ({styles.length})
            </div>
          </div>
          <div className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px] gap-2">
              <Input
                value={cardTitle}
                onChange={(e) => setCardTitle(e.target.value)}
                placeholder="技法卡名称（如：冷硬短句开场 / 情绪蓄力三拍）"
              />
              <select
                value={cardCategory}
                onChange={(e) => setCardCategory(e.target.value as typeof cardCategory)}
                className="h-9 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-2 text-xs"
              >
                <option value="opening">开篇钩子</option>
                <option value="conflict">冲突设计</option>
                <option value="twist">反转铺垫</option>
                <option value="cliffhanger">章末悬念</option>
                <option value="setting">世界观设定</option>
              </select>
            </div>
            <Textarea
              rows={2}
              value={cardBody}
              onChange={(e) => setCardBody(e.target.value)}
              placeholder="具体创作规则或偏好说明，采纳后将注入代理上下文"
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="primary"
                loading={savingCard}
                disabled={!cardTitle.trim() || !cardBody.trim()}
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => void handleCreateCard()}
              >
                新建技法卡
              </Button>
            </div>
          </div>

          <div className="space-y-2 max-h-80 overflow-y-auto">
            {cards.map((card) => (
              <div
                key={card.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3 text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">{card.title}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      size="sm"
                      variant={card.state === "suggested" ? "success" : card.state === "archived" ? "default" : "danger"}
                    >
                      {card.state}
                    </Badge>
                    {card.state !== "suggested" && (
                      <Button
                        size="icon"
                        variant="ghost"
                        title="恢复为建议卡片"
                        onClick={() => void handleCardState(card, "suggested")}
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-[var(--status-success)]" />
                      </Button>
                    )}
                    {card.state !== "archived" && (
                      <Button
                        size="icon"
                        variant="ghost"
                        title="归档"
                        onClick={() => void handleCardState(card, "archived")}
                      >
                        <Archive className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      </Button>
                    )}
                  </div>
                </div>
                <p className="text-[var(--text-secondary)] whitespace-pre-wrap">{card.body}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
