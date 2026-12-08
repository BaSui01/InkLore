import { Wrench } from "lucide-react";
import { Badge, Card } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { EmptyState } from "../components/EmptyState";
import type { AgentBuiltinToolView } from "../api/adminApi";

interface AgentToolAvailabilityProps {
  tools: AgentBuiltinToolView[];
  loadedOnce: boolean;
  loading: boolean;
  searchQuery: string;
}

export function AgentToolAvailability({ tools, loadedOnce, loading, searchQuery }: AgentToolAvailabilityProps) {
  const { t } = useTranslation();
  const query = searchQuery.trim().toLowerCase();
  const visibleTools = query
    ? tools.filter((tool) => [tool.title, tool.tool_key, tool.description].some((value) => value.toLowerCase().includes(query)))
    : tools;

  return (
    <div className="flex-1 min-h-0 overflow-auto p-4 sm:p-6" role="tabpanel">
      {!loadedOnce || (loading && !tools.length) ? (
        <p role="status" className="p-8 text-center text-xs text-[var(--text-muted)]">
          {loading ? t("common.loading") : t("admin.agents.load_unavailable")}
        </p>
      ) : visibleTools.length === 0 ? (
        <div role="status" className="py-10">
          <EmptyState
            icon={<Wrench className="w-5 h-5 text-[var(--action-primary)]" />}
            title={query ? t("admin.agents.search_empty") : t("admin.agents.empty_builtin_tools")}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visibleTools.map((tool) => (
            <Card key={tool.tool_key} className="p-4 sm:p-5 space-y-2.5">
              <div className="flex items-start gap-2 justify-between">
                <div className="min-w-0">
                  <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate">{tool.title}</h3>
                  <span className="text-[11px] font-mono text-[var(--text-muted)] block mt-0.5">{tool.tool_key}</span>
                </div>
                <Badge size="sm" variant={tool.execution_status === "available" ? "success" : "secondary"}>
                  {t(tool.execution_status === "available"
                    ? "admin.agents.executable_status"
                    : tool.execution_status === "not_bound"
                      ? "admin.agents.tool_not_bound"
                      : "admin.agents.tool_runtime_status_unknown")}
                </Badge>
              </div>
              {tool.description && <p className="text-xs text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap">{tool.description}</p>}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

