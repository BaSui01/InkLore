import { Edit3, Plus, RefreshCw, Sparkles, Users } from "lucide-react";
import { Badge, Button } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { BillingGroup } from "../api/adminApi";

export interface WalletsBillingGroupsSectionProps {
  groups: BillingGroup[];
  groupMemberCounts: Map<string, number>;
  groupFilter: string;
  loading: boolean;
  usesExternalData: boolean;
  creatingDefaultGroup: boolean;
  onRefresh: () => void;
  onCreateGroup: () => void;
  onEditGroup: (group: BillingGroup) => void;
  onQuickCreateDefaultGroup: () => void;
  onToggleGroupFilter: (code: string) => void;
}

export function WalletsBillingGroupsSection({
  groups,
  groupMemberCounts,
  groupFilter,
  loading,
  usesExternalData,
  creatingDefaultGroup,
  onRefresh,
  onCreateGroup,
  onEditGroup,
  onQuickCreateDefaultGroup,
  onToggleGroupFilter,
}: WalletsBillingGroupsSectionProps) {
  const { t } = useTranslation();

  return (
    <div className="admin-glass-surface rounded-2xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--table-head-bg)] flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
          <Users className="w-4 h-4 text-[var(--action-primary)]" />
          <span>{t("admin.billing.groups_title")}</span>
          <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
            {groups.length}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          {!usesExternalData && (
            <Button
              size="sm"
              variant="outline"
              icon={
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
                />
              }
              onClick={onRefresh}
            >
              {t("common.refresh")}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            icon={<Plus className="w-3.5 h-3.5" />}
            onClick={onCreateGroup}
          >
            {t("admin.billing.add_group_btn")}
          </Button>
        </div>
      </div>

      <div className="p-4 sm:p-5">
        {groups.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)] space-y-3">
            <p>{loading ? t("common.loading") : t("admin.billing.groups_empty")}</p>
            {!loading && (
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Sparkles className="w-3.5 h-3.5" />}
                  loading={creatingDefaultGroup}
                  onClick={onQuickCreateDefaultGroup}
                >
                  {t("admin.billing.quick_create_default_group")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={onCreateGroup}
                >
                  {t("admin.billing.add_group_btn")}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 tabular-nums">
            {groups.map((g) => {
              const isSelected = groupFilter === g.code;
              const memberCount = groupMemberCounts.get(g.code) || 0;
              return (
                <div
                  key={g.id}
                  onClick={() => onToggleGroupFilter(g.code)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onToggleGroupFilter(g.code);
                    }
                  }}
                  className={`p-4 rounded-xl border text-left transition-all duration-150 cursor-pointer flex flex-col justify-between gap-3 ${
                    isSelected
                      ? "bg-[var(--action-primary)]/10 border-[var(--action-primary)]/45 shadow-[var(--accent-glow)]"
                      : "bg-[var(--bg-paper)] border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)]/60"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-xs font-bold text-[var(--text-primary)]">
                          {g.code}
                        </span>
                        {g.is_default && (
                          <Badge variant="success" size="sm">
                            {t("admin.billing.default_badge")}
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-[var(--text-secondary)] truncate mt-0.5">
                        {g.name}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 shrink-0"
                      icon={<Edit3 className="w-3.5 h-3.5" />}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditGroup(g);
                      }}
                    >
                      {t("common.edit")}
                    </Button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-subtle)] text-[11px]">
                    <div>
                      <span className="text-[var(--text-muted)] block">
                        {t("admin.billing.group_ratio")}
                      </span>
                      <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {g.group_ratio.toFixed(4)}x
                      </span>
                    </div>
                    <div>
                      <span className="text-[var(--text-muted)] block">
                        {t("admin.billing.pre_consume_multiplier")}
                      </span>
                      <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {g.pre_consume_multiplier.toFixed(2)}x
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono">
                    <span>{t("admin.billing.group_members_count", memberCount)}</span>
                    {isSelected && (
                      <span className="text-[var(--action-primary)] font-sans font-medium">
                        {t("admin.components.reset_filters")}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
