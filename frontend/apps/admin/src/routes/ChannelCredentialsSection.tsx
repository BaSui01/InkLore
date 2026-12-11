import React from "react";
import { Eye, EyeOff, KeyRound, Lock } from "lucide-react";
import { Input } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import type { LlmChannel, LlmKey, LlmModel } from "../api/adminApi";
import { ChannelKeysSection, type ChannelKeysSectionHandle } from "./ChannelKeysSection";
import type { CreateCredentialMode, SelectedBinding } from "./channelModalTypes";

export interface ChannelCredentialsSectionProps {
  hidden: boolean;
  activeEditingChannel: LlmChannel | null;
  channelKeysCount: number;
  keySectionRef: React.RefObject<ChannelKeysSectionHandle | null>;
  keys: LlmKey[];
  localModels: LlmModel[];
  selectedBindings: SelectedBinding[];
  onDraftDirtyChange: (dirty: boolean) => void;
  onSuccess: () => Promise<void>;
  credentialMode: CreateCredentialMode;
  setCredentialMode: (mode: CreateCredentialMode) => void;
  credentialTitle: string;
  setCredentialTitle: (value: string) => void;
  formApiKey: string;
  setFormApiKey: (value: string) => void;
  showApiKey: boolean;
  setShowApiKey: (updater: (prev: boolean) => boolean) => void;
  onCredentialInputChanged: () => void;
}

export function ChannelCredentialsSection({
  hidden,
  activeEditingChannel,
  channelKeysCount,
  keySectionRef,
  keys,
  localModels,
  selectedBindings,
  onDraftDirtyChange,
  onSuccess,
  credentialMode,
  setCredentialMode,
  credentialTitle,
  setCredentialTitle,
  formApiKey,
  setFormApiKey,
  showApiKey,
  setShowApiKey,
  onCredentialInputChanged,
}: ChannelCredentialsSectionProps) {
  const { t } = useTranslation();

  return (
    <div
      className={`space-y-3 p-4 sm:p-5 rounded-2xl bg-[var(--bg-paper)] border border-[var(--border-decorative)] shadow-xs ${
        hidden ? "hidden" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-decorative)]">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-[var(--action-primary)]/10 flex items-center justify-center text-[var(--action-primary)]">
            <KeyRound className="w-3.5 h-3.5" />
          </div>
          <span className="font-semibold text-xs text-[var(--text-primary)]">
            {t("admin.channels.section_secret")}
          </span>
        </div>

        {activeEditingChannel && (
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
              channelKeysCount > 0
                ? "bg-[var(--status-success)]/12 text-[var(--status-success)]"
                : "bg-[var(--status-warning)]/12 text-[var(--status-warning)]"
            }`}
          >
            {channelKeysCount > 0
              ? t("admin.channels.edit_keys_count", String(channelKeysCount))
              : t("admin.channels.no_keys_short")}
          </span>
        )}
      </div>

      {activeEditingChannel ? (
        <div className="space-y-4">
          <ChannelKeysSection
            ref={keySectionRef}
            channel={activeEditingChannel}
            keys={keys}
            models={localModels}
            liveBoundBindings={selectedBindings}
            onDraftDirtyChange={onDraftDirtyChange}
            onSaved={onSuccess}
          />

          <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--text-secondary)] font-medium">
                  {t("admin.channel_keys.name")}
                </span>
                <Input
                  value={credentialTitle}
                  onChange={(e) => setCredentialTitle(e.target.value)}
                  placeholder={t("admin.channels.secret_label_ph")}
                />
              </label>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)] font-medium">
                    {t("admin.channels.secret_api_key_save_label")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowApiKey((prev) => !prev)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                  >
                    {showApiKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showApiKey ? t("admin.channels.hide_key") : t("admin.channels.show_key")}</span>
                  </button>
                </div>
                <Input
                  type={showApiKey ? "text" : "password"}
                  value={formApiKey}
                  onChange={(e) => {
                    setFormApiKey(e.target.value);
                    onCredentialInputChanged();
                  }}
                  placeholder={t("admin.channels.secret_api_key_save_ph")}
                  autoComplete="off"
                  className="font-mono"
                />
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setCredentialMode("api_key")}
              className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                credentialMode === "api_key"
                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                  : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span className="truncate">{t("admin.channels.secret_mode_api_key")}</span>
            </button>
            <button
              type="button"
              onClick={() => setCredentialMode("skip")}
              className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                credentialMode === "skip"
                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                  : "border-[var(--border-decorative)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              }`}
            >
              <span className="truncate">{t("admin.channels.secret_mode_skip")}</span>
            </button>
          </div>

          {credentialMode === "api_key" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--text-secondary)] font-medium">
                  {t("admin.channel_keys.name")}
                </span>
                <Input
                  value={credentialTitle}
                  onChange={(e) => setCredentialTitle(e.target.value)}
                  placeholder={t("admin.channels.secret_label_ph")}
                />
              </label>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)] font-medium">
                    {t("admin.channels.secret_api_key_save_label")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowApiKey((prev) => !prev)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                  >
                    {showApiKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showApiKey ? t("admin.channels.hide_key") : t("admin.channels.show_key")}</span>
                  </button>
                </div>
                <Input
                  type={showApiKey ? "text" : "password"}
                  value={formApiKey}
                  onChange={(e) => {
                    setFormApiKey(e.target.value);
                    onCredentialInputChanged();
                  }}
                  placeholder={t("admin.channels.secret_api_key_save_ph")}
                  autoComplete="off"
                  className="font-mono"
                />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
