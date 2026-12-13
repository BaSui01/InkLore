import { useState } from "react";
import { PlusCircle, Wrench } from "lucide-react";
import { Badge, Button, Card, useToast } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { safeErrorText } from "@inklore/transport";
import { EmptyState } from "../components/EmptyState";
import { type AgentBuiltinToolView, createAgentTool } from "../api/adminApi";
import { AgentSearchProvidersPanel } from "./AgentSearchProvidersPanel";
import { getLocalizedToolName } from "./agentLabels";

interface AgentToolAvailabilityProps {
  tools: AgentBuiltinToolView[];
  loadedOnce: boolean;
  loading: boolean;
  searchQuery: string;
  onToolsChanged?: () => void;
}

export function AgentToolAvailability({
  tools,
  loadedOnce,
  loading,
  searchQuery,
  onToolsChanged,
}: AgentToolAvailabilityProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const [bindingKey, setBindingKey] = useState<string | null>(null);

  const query = searchQuery.trim().toLowerCase();
  const visibleTools = query
    ? tools.filter((tool) =>
        [getLocalizedToolName(tool.tool_key, tool.title, t), tool.title, tool.tool_key, tool.description].some((value) =>
          value.toLowerCase().includes(query),
        ),
      )
    : tools;

  const handleBindBuiltinTool = async (tool: AgentBuiltinToolView) => {
    setBindingKey(tool.tool_key);
    try {
      const displayTitle = getLocalizedToolName(tool.tool_key, tool.title, t);
      const sideEffect =
        tool.side_effect === "transactional" || tool.side_effect === "external"
          ? tool.side_effect
          : "read_only";
      await createAgentTool({
        tool_key: tool.tool_key,
        title: displayTitle,
        side_effect: sideEffect,
        approval_required: tool.tool_key === "novel_chapter_delete",
        timeout_seconds: tool.tool_key === "novel_generate_image" ? 60 : 30,
        enabled: true,
        input_schema: tool.input_schema ?? { type: "object", properties: {} },
        output_schema: tool.output_schema ?? { type: "object", properties: {} },
      });
      toast.success(t("admin.agents.bind_tool_success", displayTitle));
      onToolsChanged?.();
    } catch (err: unknown) {
      toast.error(safeErrorText(err, t));
    } finally {
      setBindingKey(null);
    }
  };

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
            <Card key={tool.tool_key} className="p-4 sm:p-5 space-y-2.5 flex flex-col justify-between">
              <div className="space-y-2.5">
                <div className="flex items-start gap-2 justify-between">
                  <div className="min-w-0">
                    <h3 className="font-semibold text-sm text-[var(--text-primary)] truncate">
                      {getLocalizedToolName(tool.tool_key, tool.title, t)}
                    </h3>
                  </div>
                  <Badge size="sm" variant={tool.execution_status === "available" ? "success" : "secondary"}>
                    {t(tool.execution_status === "available"
                      ? "admin.agents.executable_status"
                      : tool.execution_status === "not_bound"
                        ? "admin.agents.tool_not_bound"
                        : "admin.agents.tool_runtime_status_unknown")}
                  </Badge>
                </div>
                {tool.description && (
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap">
                    {tool.description}
                  </p>
                )}
              </div>

              {tool.execution_status !== "available" && (
                <div className="pt-2 border-t border-[var(--border-decorative)] flex justify-end">
                  <Button
                    size="sm"
                    variant="outline"
                    loading={bindingKey === tool.tool_key}
                    onClick={() => void handleBindBuiltinTool(tool)}
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    <span>
                      {bindingKey === tool.tool_key
                        ? t("admin.agents.binding_tool")
                        : t("admin.agents.bind_tool_btn")}
                    </span>
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <AgentSearchProvidersPanel searchQuery={searchQuery} />
    </div>
  );
}

