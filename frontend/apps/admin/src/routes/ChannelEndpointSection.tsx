import { Input, ModelBrandIcon } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { ChannelProtocol, ProtocolMeta } from "../api/adminApi";
import { IconSelect, type IconSelectOption } from "../components/IconSelect";

export interface ChannelEndpointSectionProps {
  hidden: boolean;
  submitting: boolean;
  formProtocol: ChannelProtocol;
  channelProtocolOptions: IconSelectOption[];
  channelProtocolsLength: number;
  protocolsLoading: boolean;
  onProtocolChange: (nextProto: string) => void;
  activeChannelProtocols: ChannelProtocol[];
  formatProtocolLabel: (protocol: ChannelProtocol | string, t: (key: string) => string) => string;
  getProviderCode: (protocol: ChannelProtocol | string) => string;
  currentProtocolOption: ProtocolMeta | undefined;
  formTitle: string;
  setFormTitle: (value: string) => void;
  formBaseUrl: string;
  setFormBaseUrl: (value: string) => void;
  resolvedEndpointRoutes: Array<{
    key: string;
    protocol: ChannelProtocol;
    endpointPath: string;
    url: string;
  }>;
  formPriority: string;
  setFormPriority: (value: string) => void;
  formWeight: string;
  setFormWeight: (value: string) => void;
  formRpm: string;
  setFormRpm: (value: string) => void;
  formConcurrency: string;
  setFormConcurrency: (value: string) => void;
  formEnabled: boolean;
  setFormEnabled: (updater: (prev: boolean) => boolean) => void;
  onClearTestResult: () => void;
}

export function ChannelEndpointSection({
  hidden,
  submitting,
  formProtocol,
  channelProtocolOptions,
  channelProtocolsLength,
  protocolsLoading,
  onProtocolChange,
  activeChannelProtocols,
  formatProtocolLabel,
  getProviderCode,
  currentProtocolOption,
  formTitle,
  setFormTitle,
  formBaseUrl,
  setFormBaseUrl,
  resolvedEndpointRoutes,
  formPriority,
  setFormPriority,
  formWeight,
  setFormWeight,
  formRpm,
  setFormRpm,
  formConcurrency,
  setFormConcurrency,
  formEnabled,
  setFormEnabled,
  onClearTestResult,
}: ChannelEndpointSectionProps) {
  const { t } = useTranslation();

  return (
    <div
      className={`space-y-4 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs ${
        hidden ? "hidden" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-decorative)] flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <ModelBrandIcon
            provider={getProviderCode(formProtocol) || undefined}
            protocol={formProtocol}
            size={15}
            withTile
            tileClassName="w-6 h-6 rounded-lg"
          />
          <span className="font-semibold text-xs text-[var(--text-primary)]">
            {t("admin.channels.section_gw_config")}
          </span>
          <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--action-primary)]/10 text-[var(--action-primary)] tabular-nums">
            {t("admin.channels.active_protocols_count", String(activeChannelProtocols.length))}
          </span>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={formEnabled}
          disabled={submitting}
          onClick={() => setFormEnabled((prev) => !prev)}
          className={`inline-flex items-center gap-2 h-7 pl-1.5 pr-2.5 rounded-full border text-xs font-medium transition-colors cursor-pointer select-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
            formEnabled
              ? "bg-[var(--status-success)]/12 text-[var(--status-success)] border-[var(--status-success)]/30 hover:bg-[var(--status-success)]/18"
              : "bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-decorative)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span
            aria-hidden="true"
            className={`relative inline-flex items-center w-6 h-3.5 rounded-full transition-colors shrink-0 ${
              formEnabled ? "bg-[var(--status-success)]" : "bg-[var(--border-control)]"
            }`}
          >
            <span
              className={`inline-block w-2.5 h-2.5 rounded-full bg-white shadow-xs transition-transform ${
                formEnabled ? "translate-x-3" : "translate-x-0.5"
              }`}
            />
          </span>
          <span>{t("admin.channels.modal_enabled")}</span>
        </button>
      </div>

      {activeChannelProtocols.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {activeChannelProtocols.map((ap) => (
            <span
              key={ap}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-decorative)] font-mono text-[11px] text-[var(--text-primary)]"
            >
              <ModelBrandIcon
                protocol={ap}
                provider={getProviderCode(ap) || undefined}
                size={12}
              />
              <span>{formatProtocolLabel(ap, t)}</span>
            </span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="font-medium text-xs text-[var(--text-secondary)] block">
            {t("admin.channels.default_protocol_label")}
          </label>
          <IconSelect
            value={formProtocol}
            options={channelProtocolOptions}
            onChange={onProtocolChange}
            disabled={submitting || (protocolsLoading && channelProtocolsLength === 0)}
            ariaLabel={t("admin.channels.protocol_label")}
            size="md"
            className="w-full"
          />
        </div>

        <div className="space-y-1.5">
          <label className="font-medium text-xs text-[var(--text-secondary)] block">
            {t("admin.channels.col_title")}
          </label>
          <Input
            value={formTitle}
            onChange={(e) => {
              setFormTitle(e.target.value);
              onClearTestResult();
            }}
            placeholder={t("admin.channels.modal_title_ph")}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="font-medium text-xs text-[var(--text-secondary)] block">
          {currentProtocolOption?.is_decision_endpoint
            ? t("admin.channels.endpoint_label")
            : t("admin.channels.modal_base_url")}
        </label>
        <Input
          value={formBaseUrl}
          onChange={(e) => {
            setFormBaseUrl(e.target.value);
            onClearTestResult();
          }}
          placeholder={
            currentProtocolOption?.is_decision_endpoint
              ? t("admin.channels.endpoint_ph")
              : t("admin.channels.modal_base_url_ph")
          }
        />
        <div className="space-y-0.5">
          {resolvedEndpointRoutes.map((route) => (
            <p
              key={route.key}
              className="text-[11px] font-mono text-[var(--text-muted)] truncate"
              title={route.url}
            >
              {t("admin.channels.endpoint_preview", `${route.protocol} · POST ${route.url}`)}
            </p>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
        <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
          <span>{t("admin.channels.modal_priority")}</span>
          <Input
            type="number"
            min="0"
            max="100"
            value={formPriority}
            onChange={(e) => setFormPriority(e.target.value)}
            className="font-mono h-8"
          />
        </label>
        <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
          <span>{t("admin.channels.modal_weight")}</span>
          <Input
            type="number"
            min="1"
            max="1000"
            value={formWeight}
            onChange={(e) => setFormWeight(e.target.value)}
            className="font-mono h-8"
          />
        </label>
        <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
          <span>{t("admin.channels.modal_rpm")}</span>
          <Input
            type="number"
            min="1"
            max="100000"
            value={formRpm}
            onChange={(e) => setFormRpm(e.target.value)}
            className="font-mono h-8"
          />
        </label>
        <label className="space-y-1 text-[11px] text-[var(--text-secondary)]">
          <span>{t("admin.channels.modal_concurrency")}</span>
          <Input
            type="number"
            min="1"
            max="1000"
            value={formConcurrency}
            onChange={(e) => setFormConcurrency(e.target.value)}
            className="font-mono h-8"
          />
        </label>
      </div>
    </div>
  );
}
