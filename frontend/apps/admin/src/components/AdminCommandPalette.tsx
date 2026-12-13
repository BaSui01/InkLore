/**
 * @inklore/admin-console - 悬浮胶囊全局命令面板 (⌘K / Ctrl+K)
 * 提供跨页面快速导航与主题/材质/语言快捷切换，不介入任何业务逻辑状态。
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  Bot,
  CornerDownLeft,
  Cpu,
  Globe,
  Layers,
  Mail,
  Moon,
  Search,
  Server,
  ShieldCheck,
  Sun,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useImeComposition, useTheme } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { type AdminView } from "../navigation";

export interface AdminCommandPaletteProps {
  currentView: AdminView;
  isSuperAdmin: boolean;
  onNavigate: (view: AdminView) => void;
}

interface CommandEntry {
  id: string;
  group: "navigation" | "actions";
  label: string;
  keywords: string;
  icon: React.ReactNode;
  active?: boolean;
  run: () => void;
}

export function AdminCommandPalette({
  currentView,
  isSuperAdmin,
  onNavigate,
}: AdminCommandPaletteProps) {
  const { t, locale, setLocale } = useTranslation();
  const { mode, setMode } = useTheme();
  const ime = useImeComposition();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (ime.shouldBlockKeyAction(e)) return;
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === "Escape" && open) {
        if (ime.shouldBlockKeyAction(e)) return;
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, ime]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      const raf = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(raf);
    }
  }, [open]);

  const entries = useMemo<CommandEntry[]>(() => {
    const navs: CommandEntry[] = [
      {
        id: "nav:dashboard",
        group: "navigation",
        label: t("admin.sidebar.nav_dashboard"),
        keywords: "dashboard gateway overview 网关 监控 概览",
        icon: <Activity className="w-4 h-4" />,
        active: currentView === "dashboard",
        run: () => onNavigate("dashboard"),
      },
      {
        id: "nav:channels",
        group: "navigation",
        label: t("admin.sidebar.nav_channels"),
        keywords: "channels keys provider 渠道 密钥",
        icon: <Layers className="w-4 h-4" />,
        active: currentView === "channels",
        run: () => onNavigate("channels"),
      },
      {
        id: "nav:models",
        group: "navigation",
        label: t("admin.sidebar.nav_models"),
        keywords: "models pricing catalog 模型 价格 目录",
        icon: <Cpu className="w-4 h-4" />,
        active: currentView === "models",
        run: () => onNavigate("models"),
      },
      {
        id: "nav:users",
        group: "navigation",
        label: t("admin.sidebar.nav_users"),
        keywords: "users members billing quota 用户 计费 成员",
        icon: <Users className="w-4 h-4" />,
        active: currentView === "users",
        run: () => onNavigate("users"),
      },
      {
        id: "nav:quotas",
        group: "navigation",
        label: t("admin.sidebar.nav_quotas"),
        keywords: "quotas wallets billing groups topup recharge balance 额度 钱包 充值 配额 分组",
        icon: <Wallet className="w-4 h-4" />,
        active: currentView === "quotas",
        run: () => onNavigate("quotas"),
      },
      {
        id: "nav:agents",
        group: "navigation",
        label: t("admin.sidebar.nav_agents"),
        keywords: "agents workflows mcp tools policies 智能体 工具",
        icon: <Bot className="w-4 h-4" />,
        active: currentView === "agents",
        run: () => onNavigate("agents"),
      },
      {
        id: "nav:mcp-servers",
        group: "navigation",
        label: t("admin.sidebar.nav_mcp"),
        keywords: "mcp server tools protocol 服务器 工具 审计",
        icon: <Server className="w-4 h-4" />,
        active: currentView === "mcp-servers",
        run: () => onNavigate("mcp-servers"),
      },
      {
        id: "nav:logs",
        group: "navigation",
        label: t("admin.sidebar.nav_logs"),
        keywords: "logs audit trace 日志 审计",
        icon: <ShieldCheck className="w-4 h-4" />,
        active: currentView === "logs",
        run: () => onNavigate("logs"),
      },
    ];

    if (isSuperAdmin) {
      navs.push({
        id: "nav:mail-settings",
        group: "navigation",
        label: t("mail.title"),
        keywords: "mail smtp resend email 邮件 配置",
        icon: <Mail className="w-4 h-4" />,
        active: currentView === "mail-settings",
        run: () => onNavigate("mail-settings"),
      });
    }

    const actions: CommandEntry[] = [
      {
        id: "action:theme",
        group: "actions",
        label: t("admin.command.action_toggle_theme"),
        keywords: "theme dark light mode 主题 深色 浅色",
        icon: mode === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />,
        run: () => setMode(mode === "dark" ? "light" : "dark"),
      },
      {
        id: "action:lang",
        group: "actions",
        label: t("admin.command.action_toggle_lang"),
        keywords: "language locale english chinese 语言 中英文",
        icon: <Globe className="w-4 h-4" />,
        run: () => setLocale(locale.startsWith("zh") ? "en-US" : "zh-CN"),
      },
    ];

    return [...navs, ...actions];
  }, [t, currentView, isSuperAdmin, onNavigate, mode, setMode, locale, setLocale]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q)
    );
  }, [entries, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const executeEntry = (entry: CommandEntry) => {
    entry.run();
    setOpen(false);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (ime.shouldBlockKeyAction(e) || filtered.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filtered[activeIndex] ?? filtered[0];
      if (target) executeEntry(target);
    }
  };

  const navItems = filtered.filter((e) => e.group === "navigation");
  const actionItems = filtered.filter((e) => e.group === "actions");

  const dialogNode = open ? (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("admin.command.trigger_label")}
    >
      <div
        className="fixed inset-0 bg-[var(--overlay-backdrop)] backdrop-blur-xs inklore-backdrop-enter"
        onClick={() => setOpen(false)}
      />
      <div className="inklore-glass-modal inklore-modal-surface relative z-10 w-full max-w-lg rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] overflow-hidden text-[var(--text-primary)]">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onCompositionStart={ime.handleCompositionStart}
            onCompositionEnd={ime.handleCompositionEnd}
            onKeyDown={handleInputKeyDown}
            placeholder={t("admin.command.placeholder")}
            className="flex-1 min-w-0 bg-transparent border-0 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-0"
            style={{ backgroundColor: "transparent", border: "none", boxShadow: "none" }}
          />
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t("ui.close")}
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-2 space-y-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              {t("admin.command.empty")}
            </div>
          ) : (
            <>
              {navItems.length > 0 && (
                <div className="space-y-1">
                  <div className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {t("admin.command.group_navigation")}
                  </div>
                  {navItems.map((item) => {
                    const idx = filtered.indexOf(item);
                    const selected = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => executeEntry(item)}
                        className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-xs font-medium transition-all duration-150 cursor-pointer ${
                          selected
                            ? "bg-[var(--action-primary)]/14 text-[var(--text-primary)] border border-[var(--action-primary)]/28"
                            : "border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span className={selected || item.active ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"}>
                            {item.icon}
                          </span>
                          <span className="truncate">{item.label}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          {item.active && (
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--action-primary)]" />
                          )}
                          {selected && <CornerDownLeft className="w-3.5 h-3.5 text-[var(--text-muted)]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {actionItems.length > 0 && (
                <div className="space-y-1">
                  <div className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {t("admin.command.group_actions")}
                  </div>
                  {actionItems.map((item) => {
                    const idx = filtered.indexOf(item);
                    const selected = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => executeEntry(item)}
                        className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-xs font-medium transition-all duration-150 cursor-pointer ${
                          selected
                            ? "bg-[var(--action-primary)]/14 text-[var(--text-primary)] border border-[var(--action-primary)]/28"
                            : "border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span className={selected ? "text-[var(--action-primary)]" : "text-[var(--text-muted)]"}>
                            {item.icon}
                          </span>
                          <span className="truncate">{item.label}</span>
                        </span>
                        {selected && <CornerDownLeft className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("admin.command.trigger_label")}
        className="admin-floating-pill h-9 px-3.5 w-full max-w-[290px] flex items-center justify-between gap-3 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-control)] transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      >
        <span className="flex items-center gap-2 min-w-0">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <span className="truncate">{t("admin.command.trigger_label")}</span>
        </span>
        <kbd className="inklore-kbd shrink-0">⌘K</kbd>
      </button>

      {dialogNode && typeof document !== "undefined"
        ? createPortal(dialogNode, document.body)
        : dialogNode}
    </>
  );
}
