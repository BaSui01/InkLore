import { Input } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import {
  ModelType,
  computeMaxInputTokens,
  requiresZeroOutputTokens,
} from "../utils/modelCapabilities";

export interface ModelTokenValidationResult {
  contextWindow: number;
  maxOutputTokens: number;
  maxInputTokens: number | null;
  contextError: boolean;
  outputError: boolean;
  inputError: boolean;
  errorKey: string | null;
}

export function validateModelTokenTernary(
  modelType: ModelType,
  contextWindowRaw: string,
  maxOutputRaw: string
): ModelTokenValidationResult {
  const zeroLocked = requiresZeroOutputTokens(modelType);
  const ctxTrim = contextWindowRaw.trim();
  const outTrim = zeroLocked ? "0" : maxOutputRaw.trim();

  const ctxNum = ctxTrim === "" ? NaN : Number(ctxTrim);
  const outNum = outTrim === "" ? NaN : Number(outTrim);

  const ctxValid =
    Number.isInteger(ctxNum) && ctxNum >= 2 && ctxNum <= 10_000_000;
  const outRangeValid =
    Number.isInteger(outNum) && outNum >= 0 && outNum <= 1_000_000;
  const outTypeValid =
    outRangeValid &&
    (modelType === "llm" ? outNum >= 1 : zeroLocked ? outNum === 0 : true);

  const maxInputTokens =
    Number.isInteger(ctxNum) && Number.isInteger(outNum)
      ? computeMaxInputTokens(ctxNum, outNum)
      : null;

  const inputValid = maxInputTokens !== null && maxInputTokens >= 1;

  let errorKey: string | null = null;
  if (!ctxValid) {
    errorKey = "admin.models.err_context_window_range";
  } else if (!outRangeValid) {
    errorKey = "admin.models.err_max_output_range";
  } else if (modelType === "llm" && outNum < 1) {
    errorKey = "admin.models.err_llm_output_min";
  } else if (!inputValid) {
    errorKey = "admin.models.err_max_input_min";
  }

  return {
    contextWindow: ctxNum,
    maxOutputTokens: outNum,
    maxInputTokens,
    contextError: !ctxValid,
    outputError: !outTypeValid,
    inputError: !inputValid,
    errorKey,
  };
}

interface ModelTokenFieldsProps {
  modelType: ModelType;
  formModelContextWindow: string;
  formModelMaxOutput: string;
  setFormModelContextWindow: (value: string) => void;
  setFormModelMaxOutput: (value: string) => void;
}

function formatTokensLabel(
  num: number,
  approxLabel: (val: string) => string
): string {
  if (!Number.isFinite(num)) return "";
  const formatted = num.toLocaleString();
  let approx = "";
  if (num >= 1_000_000) {
    approx = approxLabel(
      `${(num / 1_000_000).toFixed(num % 1_000_000 === 0 ? 0 : 2)}M`
    );
  } else if (num >= 1_000) {
    approx = approxLabel(`${Math.round(num / 1_000)}K`);
  }
  return `${formatted} Tokens${approx}`;
}

export function ModelTokenFields({
  modelType,
  formModelContextWindow,
  formModelMaxOutput,
  setFormModelContextWindow,
  setFormModelMaxOutput,
}: ModelTokenFieldsProps) {
  const { t } = useTranslation();
  const approxLabel = (val: string) => t("admin.models.token_approx", val);
  const zeroLocked = requiresZeroOutputTokens(modelType);
  const validation = validateModelTokenTernary(
    modelType,
    formModelContextWindow,
    formModelMaxOutput
  );

  return (
    <div className="space-y-2">
      {zeroLocked ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="font-semibold text-[var(--text-secondary)]">
              {t("admin.models.modal_context_window")}
            </label>
            {Number.isInteger(validation.contextWindow) && (
              <span
                className={`text-[11px] font-mono font-medium ${
                  validation.contextError
                    ? "text-[var(--status-danger)]"
                    : "text-[var(--action-primary)]"
                }`}
              >
                {formatTokensLabel(validation.contextWindow, approxLabel)}
              </span>
            )}
          </div>
          <Input
            type="number"
            min={2}
            max={10000000}
            value={formModelContextWindow}
            onChange={(e) => setFormModelContextWindow(e.target.value)}
            className={
              validation.contextError
                ? "border-[var(--status-danger)] focus:border-[var(--status-danger)]"
                : ""
            }
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                ["8192", "8K"],
                ["128000", "128K"],
                ["200000", "200K"],
                ["1000000", "1M"],
                ["2000000", "2M"],
                ["10000000", "10M"],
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
            <span className="text-[11px] text-[var(--text-muted)]">
              {t("admin.models.zero_output_summary")}
            </span>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* Column 1: context_window */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.modal_context_window")}
              </label>
              {Number.isInteger(validation.contextWindow) && (
                <span
                  className={`text-[11px] font-mono font-medium ${
                    validation.contextError
                      ? "text-[var(--status-danger)]"
                      : "text-[var(--action-primary)]"
                  }`}
                >
                  {formatTokensLabel(validation.contextWindow, approxLabel)}
                </span>
              )}
            </div>
            <Input
              type="number"
              min={2}
              max={10000000}
              value={formModelContextWindow}
              onChange={(e) => setFormModelContextWindow(e.target.value)}
              className={
                validation.contextError
                  ? "border-[var(--status-danger)] focus:border-[var(--status-danger)]"
                  : ""
              }
            />
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {[
                ["8192", "8K"],
                ["128000", "128K"],
                ["200000", "200K"],
                ["1000000", "1M"],
                ["2000000", "2M"],
                ["10000000", "10M"],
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

          {/* Column 2: max_output_tokens */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.modal_max_output")}
              </label>
              {Number.isInteger(validation.maxOutputTokens) && (
                <span
                  className={`text-[11px] font-mono font-medium ${
                    validation.outputError
                      ? "text-[var(--status-danger)]"
                      : "text-[var(--action-primary)]"
                  }`}
                >
                  {formatTokensLabel(validation.maxOutputTokens, approxLabel)}
                </span>
              )}
            </div>
            <Input
              type="number"
              min={modelType === "llm" ? 1 : 0}
              max={1000000}
              value={formModelMaxOutput}
              onChange={(e) => setFormModelMaxOutput(e.target.value)}
              className={
                validation.outputError
                  ? "border-[var(--status-danger)] focus:border-[var(--status-danger)]"
                  : ""
              }
            />
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {[
                ...(modelType === "image" ? ([["0", "0"]] as const) : []),
                ["8192", "8K"],
                ["16384", "16K"],
                ["65536", "64K"],
                ["128000", "128K"],
                ["384000", "384K"],
                ["1000000", "1M"],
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

          {/* Column 3: max_input_tokens (read-only live calculated) */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="font-semibold text-[var(--text-secondary)]">
                {t("admin.models.modal_max_input")}
              </label>
              {validation.maxInputTokens !== null && (
                <span
                  className={`text-[11px] font-mono font-medium ${
                    validation.inputError
                      ? "text-[var(--status-danger)]"
                      : "text-[var(--status-success)]"
                  }`}
                >
                  {formatTokensLabel(validation.maxInputTokens, approxLabel)}
                </span>
              )}
            </div>
            <div
              className={`h-9 px-3 rounded-xl border flex items-center font-mono text-xs tabular-nums ${
                validation.inputError
                  ? "bg-[var(--status-danger)]/10 border-[var(--status-danger)] text-[var(--status-danger)] font-semibold"
                  : "bg-[var(--bg-subtle)]/60 border-[var(--border-decorative)] text-[var(--text-primary)]"
              }`}
            >
              {validation.maxInputTokens !== null
                ? validation.maxInputTokens.toLocaleString()
                : "-"}
            </div>
            <p className="text-[11px] text-[var(--text-muted)] pt-0.5 font-mono">
              {t("admin.models.max_input_formula")}
            </p>
          </div>
        </div>
      )}

      {validation.errorKey && (
        <p className="text-[11px] font-medium text-[var(--status-danger)]">
          {t(validation.errorKey)}
        </p>
      )}
    </div>
  );
}
