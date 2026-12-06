import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search, CornerDownLeft, X } from "lucide-react";
import { cn } from "../utils/cn";
import { isImeComposing } from "../utils/ime";
import { useTranslation } from "@inklore/i18n";

export interface CommandPaletteItem {
  id: string;
  label: string;
  description?: string;
  group: string;
  keywords?: string[];
  shortcut?: string;
  icon?: React.ReactNode;
  accent?: "default" | "gold";
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandPaletteItem[];
  placeholder?: string;
  emptyText?: string;
}

export function CommandPalette({
  open,
  onClose,
  items,
  placeholder,
  emptyText,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  const resolvedPlaceholder = placeholder ?? t("ui.palette.placeholder");
  const resolvedEmptyText = emptyText ?? t("ui.palette.empty");
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const haystack = [
        item.label,
        item.description || "",
        item.group,
        ...(item.keywords || []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, CommandPaletteItem[]>();
    for (const item of filtered) {
      const list = map.get(item.group) || [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) =>
          filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === "Enter") {
        const target = filtered[activeIndex];
        if (target) {
          e.preventDefault();
          onClose();
          target.onSelect();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, filtered, activeIndex, onClose]);

  if (!open) return null;

  let flatIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("ui.palette.ariaLabel")}
    >
      <div
        className="fixed inset-0 bg-[var(--overlay-backdrop)] backdrop-blur-xs inklore-backdrop-enter"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-[560px] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_24px_64px_-12px_rgba(20,25,21,0.32)] overflow-hidden inklore-modal-surface">
        {/* Search input */}
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={resolvedPlaceholder}
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              aria-label={t("ui.palette.clear")}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="inklore-kbd">ESC</kbd>
        </div>

        {/* Command list */}
        <div className="max-h-[360px] overflow-y-auto p-2 space-y-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--text-muted)]">{resolvedEmptyText}</div>
          ) : (
            grouped.map(([groupName, groupItems]) => (
              <div key={groupName}>
                <div className="px-2.5 py-1 text-[11px] font-medium tracking-wider text-[var(--text-muted)]">
                  {groupName}
                </div>
                <div className="space-y-0.5">
                  {groupItems.map((item) => {
                    flatIndex += 1;
                    const idx = flatIndex;
                    const isActive = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => {
                          onClose();
                          item.onSelect();
                        }}
                        className={cn(
                          "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors duration-100 cursor-pointer",
                          isActive
                            ? item.accent === "gold"
                              ? "bg-[var(--accent-gold-subtle)] text-[var(--accent-gold-text)]"
                              : "bg-[var(--action-primary)]/10 text-[var(--action-primary)]"
                            : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                        )}
                      >
                        {item.icon && (
                          <span
                            className={cn(
                              "shrink-0",
                              isActive
                                ? item.accent === "gold"
                                  ? "text-[var(--accent-gold)]"
                                  : "text-[var(--action-primary)]"
                                : "text-[var(--text-muted)]"
                            )}
                          >
                            {item.icon}
                          </span>
                        )}
                        <span className="flex-1 min-w-0">
                          <span className="block text-sm font-medium truncate">{item.label}</span>
                          {item.description && (
                            <span className="block text-xs text-[var(--text-muted)] truncate mt-0.5">
                              {item.description}
                            </span>
                          )}
                        </span>
                        {item.shortcut && <kbd className="inklore-kbd shrink-0">{item.shortcut}</kbd>}
                        {isActive && (
                          <CornerDownLeft className="w-3.5 h-3.5 shrink-0 opacity-70" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer hints */}
        <div className="flex items-center justify-between px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="inklore-kbd">↑</kbd>
              <kbd className="inklore-kbd">↓</kbd>
              <span>{t("ui.palette.navigate")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inklore-kbd">↵</kbd>
              <span>{t("ui.palette.select")}</span>
            </span>
          </div>
          <span>{t("ui.palette.brand")}</span>
        </div>
      </div>
    </div>
  );
}
