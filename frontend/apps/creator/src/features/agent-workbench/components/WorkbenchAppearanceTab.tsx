import React from "react";
import { Check, ChevronDown, Languages, Moon, Sun } from "lucide-react";
import { useI18n } from "@inklore/i18n";
import { useTheme } from "@inklore/ui";
import type { WorkbenchPrefs } from "../store/useWorkbenchPrefs";
import { AgentMotionIcon, MOTION_STAGE_CATALOG } from "./AgentMotionIcons";
import { MOTION_PACKS } from "./workbenchSettingsHelpers";

export interface WorkbenchAppearanceTabProps {
  zh: boolean;
  prefs: WorkbenchPrefs;
  onUpdate: (patch: Partial<WorkbenchPrefs>) => void;
  langDropdownOpen: boolean;
  setLangDropdownOpen: React.Dispatch<React.SetStateAction<boolean>>;
  langDropdownRef: React.RefObject<HTMLDivElement | null>;
}

export function WorkbenchAppearanceTab({
  zh,
  prefs,
  onUpdate,
  langDropdownOpen,
  setLangDropdownOpen,
  langDropdownRef,
}: WorkbenchAppearanceTabProps) {
  const { setLocale } = useI18n();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();

  return (
    <div className="flex flex-col gap-4">
      {/* Theme & Language Row */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Light / Dark Theme Cards */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
          <div className="text-xs font-bold text-[var(--text-primary)]">
            {zh ? "界面主题外观" : "Interface Theme"}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => {
                setThemeMode("light");
                onUpdate({ dark: false });
              }}
              className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                themeMode !== "dark"
                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                  : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/40"
              }`}
            >
              <div className="settings-theme-preview-light mb-2 overflow-hidden rounded-lg">
                <div className="settings-preview-bar flex h-3 items-center gap-1 px-1.5">
                  <span className="h-1.5 w-1.5 rounded-full settings-preview-accent" />
                  <span className="h-1 w-6 rounded bg-current opacity-20" />
                </div>
                <div className="grid grid-cols-[1fr_2fr] gap-1 p-1.5">
                  <div className="settings-preview-block h-6 rounded" />
                  <div className="settings-preview-block h-6 rounded" />
                </div>
              </div>
              <div className="flex items-center justify-between gap-1 text-xs font-bold text-[var(--text-primary)]">
                <span className="inline-flex items-center gap-1.5">
                  <Sun size={12} className="text-[var(--accent-gold)]" aria-hidden="true" />
                  <span>{zh ? "浅色宣纸" : "Light Paper"}</span>
                </span>
                {themeMode !== "dark" ? (
                  <Check size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                ) : null}
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setThemeMode("dark");
                onUpdate({ dark: true });
              }}
              className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                themeMode === "dark"
                  ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                  : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/40"
              }`}
            >
              <div className="settings-theme-preview-dark mb-2 overflow-hidden rounded-lg">
                <div className="settings-preview-bar flex h-3 items-center gap-1 px-1.5">
                  <span className="h-1.5 w-1.5 rounded-full settings-preview-accent" />
                  <span className="h-1 w-6 rounded bg-current opacity-25" />
                </div>
                <div className="grid grid-cols-[1fr_2fr] gap-1 p-1.5">
                  <div className="settings-preview-block h-6 rounded" />
                  <div className="settings-preview-block h-6 rounded" />
                </div>
              </div>
              <div className="flex items-center justify-between gap-1 text-xs font-bold text-[var(--text-primary)]">
                <span className="inline-flex items-center gap-1.5">
                  <Moon size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                  <span>{zh ? "深邃墨夜" : "Dark Ink"}</span>
                </span>
                {themeMode === "dark" ? (
                  <Check size={12} className="text-[var(--action-primary)]" aria-hidden="true" />
                ) : null}
              </div>
            </button>
          </div>
        </div>

        {/* Language Switcher */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
            <Languages size={13} className="text-[var(--action-primary)]" aria-hidden="true" />
            <span>{zh ? "界面语言" : "Interface Language"}</span>
          </div>
          <div ref={langDropdownRef} className="relative">
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={langDropdownOpen}
              onClick={() => setLangDropdownOpen((v) => !v)}
              className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-decorative)] bg-[var(--bg-surface)] px-3 text-left text-xs text-[var(--text-primary)] transition-colors hover:border-[var(--border-control)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-semibold">
                  {zh ? "简体中文" : "English"}
                </span>
                <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {zh ? "zh-CN" : "en-US"}
                </span>
              </span>
              <ChevronDown
                size={13}
                className={`shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                  langDropdownOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>

            {langDropdownOpen ? (
              <div
                role="listbox"
                aria-label={zh ? "界面语言" : "Interface Language"}
                className="absolute left-0 right-0 top-[calc(100%+4px)] z-40 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-1 shadow-xl"
              >
                {[
                  {
                    code: "zh-CN" as const,
                    lang: "zh" as const,
                    title: "简体中文",
                  },
                  {
                    code: "en-US" as const,
                    lang: "en" as const,
                    title: "English",
                  },
                ].map((item) => {
                  const active = item.lang === "zh" ? zh : !zh;
                  return (
                    <button
                      key={item.code}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => {
                        setLocale(item.code);
                        onUpdate({ lang: item.lang });
                        setLangDropdownOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--action-primary)]/10 font-semibold text-[var(--action-primary)]"
                          : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/60"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span>{item.title}</span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {item.code}
                        </span>
                      </span>
                      {active ? (
                        <Check size={13} className="shrink-0" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Motion Pack Selector */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
        <div className="text-xs font-bold text-[var(--text-primary)]">
          {zh ? "智能体运行动效方案" : "Agent Motion Style"}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {MOTION_PACKS.map((pk) => {
            const active = prefs.animPack === pk.id;
            return (
              <button
                key={pk.id}
                type="button"
                className={`flex flex-col gap-2 rounded-xl border p-3 text-left transition-all cursor-pointer ${
                  active
                    ? "border-[var(--action-primary)] bg-[var(--action-primary)]/8 ring-1 ring-[var(--action-primary)]/25"
                    : "border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]/40"
                }`}
                onClick={() => onUpdate({ animPack: pk.id })}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <AgentMotionIcon kind="think" pack={pk.id} />
                    <AgentMotionIcon kind="radar" pack={pk.id} />
                    <AgentMotionIcon kind="nib" pack={pk.id} />
                    <AgentMotionIcon kind="guard" pack={pk.id} />
                    <AgentMotionIcon kind="spawn" pack={pk.id} />
                    <span className="ml-1 text-xs font-bold text-[var(--text-primary)]">
                      {zh ? pk.nameZh : pk.nameEn}
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      active
                        ? "bg-[var(--action-primary)]/15 text-[var(--action-primary)]"
                        : "bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                    }`}
                  >
                    {active ? (zh ? "当前" : "Active") : zh ? pk.tagZh : pk.tagEn}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Motion Stage Preview */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-[var(--text-primary)]">
            {zh ? "实时动效预览舞台" : "Live Motion Preview Stage"}
          </span>
          <span className="text-[10.5px] font-medium text-[var(--action-primary)]">
            {MOTION_PACKS.find((p) => p.id === prefs.animPack)?.[
              zh ? "nameZh" : "nameEn"
            ] ?? prefs.animPack}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {MOTION_STAGE_CATALOG.map((stage) => (
            <div
              key={stage.kind}
              title={zh ? stage.scopeZh : stage.scopeEn}
              className="flex items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
            >
              <AgentMotionIcon kind={stage.kind} pack={prefs.animPack} />
              <div className="min-w-0">
                <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                  {zh ? stage.titleZh : stage.titleEn}
                </div>
                <div className="truncate text-[10px] text-[var(--text-muted)]">
                  {zh ? stage.scopeZh : stage.scopeEn}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
