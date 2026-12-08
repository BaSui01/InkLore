import { Cpu, Eye, Layers, Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "@inklore/i18n";

type ModelStats = {
  total: number;
  llmCount: number;
  visionCount: number;
  unboundCount: number;
};

export function ModelStatsOverview({ stats }: { stats: ModelStats }) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      <StatCard icon={<Cpu className="w-4 h-4" />} label={t("admin.models.stats_total")} value={stats.total} tone="primary" />
      <StatCard icon={<Sparkles className="w-4 h-4" />} label={t("admin.models.stats_llm")} value={stats.llmCount} tone="info" />
      <StatCard icon={<Eye className="w-4 h-4" />} label={t("admin.models.stats_vision")} value={stats.visionCount} tone="success" />
      <StatCard icon={<Layers className="w-4 h-4" />} label={t("admin.models.stats_unbound")} value={stats.unboundCount} tone="warning" />
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  tone: "primary" | "info" | "success" | "warning";
}) {
  const toneClass = {
    primary: "bg-[var(--action-primary)]/12 text-[var(--action-primary)]",
    info: "bg-[var(--status-info)]/12 text-[var(--status-info)]",
    success: "bg-[var(--status-success)]/12 text-[var(--status-success)]",
    warning: "bg-[var(--status-warning)]/12 text-[var(--status-warning)]",
  }[tone];
  return (
    <div className="inklore-glass-card flex items-center gap-3 p-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_1px_2px_rgba(24,32,26,0.03)]">
      <div className={`w-9 h-9 rounded-xl ${toneClass} flex items-center justify-center shrink-0`}>{icon}</div>
      <div className="min-w-0">
        <span className="text-[11px] text-[var(--text-muted)] block truncate">{label}</span>
        <span className="font-bold text-base text-[var(--text-primary)] font-mono tabular-nums">{value}</span>
      </div>
    </div>
  );
}
