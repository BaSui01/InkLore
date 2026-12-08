import { Input } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";

interface ModelTokenFieldsProps {
  formModelContextWindow: string;
  formModelMaxOutput: string;
  setFormModelContextWindow: (value: string) => void;
  setFormModelMaxOutput: (value: string) => void;
}

function formatTokensLabel(raw: string | number, approxLabel: (val: string) => string): string {
  const num = typeof raw === "string" ? parseInt(raw, 10) : raw;
  if (!num || isNaN(num)) return "";
  const formatted = num.toLocaleString();
  let approx = "";
  if (num >= 1_000_000) {
    approx = approxLabel(`${(num / 1_000_000).toFixed(num % 1_000_000 === 0 ? 0 : 2)}M`);
  } else if (num >= 1_000) {
    approx = approxLabel(`${Math.round(num / 1_000)}K`);
  }
  return `${formatted} Tokens${approx}`;
}

export function ModelTokenFields({
  formModelContextWindow,
  formModelMaxOutput,
  setFormModelContextWindow,
  setFormModelMaxOutput,
}: ModelTokenFieldsProps) {
  const { t } = useTranslation();
  const approxLabel = (val: string) => t("admin.models.token_approx", val);
  const maxOutNum = parseInt(formModelMaxOutput, 10);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="font-semibold text-[var(--text-secondary)]">
            {t("admin.models.modal_context_window")}
          </label>
          {formModelContextWindow && (
            <span className="text-[11px] font-mono text-[var(--action-primary)] font-medium">
              {formatTokensLabel(formModelContextWindow, approxLabel)}
            </span>
          )}
        </div>
        <Input
          type="number"
          value={formModelContextWindow}
          onChange={(e) => setFormModelContextWindow(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {[
            ["128000", "128K"],
            ["200000", "200K"],
            ["1000000", "1M"],
            ["1048576", "1.05M"],
            ["2000000", "2M"],
          ].map(([val, lbl]) => (
            <button
              key={val}
              type="button"
              onClick={() => setFormModelContextWindow(val)}
              className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)] border border-[var(--border-decorative)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="font-semibold text-[var(--text-secondary)]">
            {t("admin.models.modal_max_output")}
          </label>
          {formModelMaxOutput && (
            <span
              className={`text-[11px] font-mono font-medium ${
                maxOutNum > 400000
                  ? "text-[var(--status-danger)]"
                  : "text-[var(--action-primary)]"
              }`}
            >
              {maxOutNum > 400000
                ? t("admin.models.token_over_limit")
                : formatTokensLabel(formModelMaxOutput, approxLabel)}
            </span>
          )}
        </div>
        <Input
          type="number"
          value={formModelMaxOutput}
          onChange={(e) => setFormModelMaxOutput(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {[
            ["8192", "8K"],
            ["16384", "16K"],
            ["32768", "32K"],
            ["65536", "64K"],
            ["128000", "128K"],
            ["384000", "384K"],
          ].map(([val, lbl]) => (
            <button
              key={val}
              type="button"
              onClick={() => setFormModelMaxOutput(val)}
              className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)] border border-[var(--border-decorative)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
