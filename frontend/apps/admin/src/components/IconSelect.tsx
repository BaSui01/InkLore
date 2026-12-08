import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { usePopoverPresence } from "@inklore/ui";

export interface IconSelectOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
  badge?: string;
  disabled?: boolean;
}

export interface IconSelectProps {
  value: string;
  options: IconSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  placement?: "auto" | "top" | "bottom";
  size?: "xs" | "sm" | "md";
  className?: string;
  menuClassName?: string;
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxHeight: number;
  openUpward: boolean;
}

export function IconSelect({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  placeholder,
  placement = "auto",
  size = "md",
  className = "",
  menuClassName = "",
}: IconSelectProps) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const popover = usePopoverPresence(open);
  const [activeIndex, setActiveIndex] = useState(0);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const computeCoords = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const minWidth = Math.max(rect.width, size === "xs" ? 156 : 220);

    let openUpward = false;
    if (placement === "top") {
      openUpward = spaceAbove >= 120 || spaceAbove >= spaceBelow;
    } else if (placement === "bottom") {
      openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
    } else {
      openUpward = spaceBelow < 220 && spaceAbove > spaceBelow;
    }

    const availableHeight = Math.max(120, Math.min(260, openUpward ? spaceAbove : spaceBelow));
    const maxAllowedLeft = Math.max(12, window.innerWidth - minWidth - 12);
    const left = Math.min(Math.max(12, rect.left), maxAllowedLeft);

    if (openUpward) {
      setCoords({
        bottom: window.innerHeight - rect.top + 6,
        left,
        minWidth,
        maxHeight: availableHeight,
        openUpward: true,
      });
    } else {
      setCoords({
        top: rect.bottom + 6,
        left,
        minWidth,
        maxHeight: availableHeight,
        openUpward: false,
      });
    }
  }, [placement, size]);

  useEffect(() => {
    if (!open) return;
    computeCoords();
    const idx = options.findIndex((opt) => opt.value === value && !opt.disabled);
    setActiveIndex(idx >= 0 ? idx : Math.max(0, options.findIndex((opt) => !opt.disabled)));

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      computeCoords();
    };

    const handleResize = () => computeCoords();

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => {
          if (options.length === 0) return 0;
          for (let step = 1; step <= options.length; step++) {
            const next = (prev + step) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return prev;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => {
          if (options.length === 0) return 0;
          for (let step = 1; step <= options.length; step++) {
            const next = (prev - step + options.length) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return prev;
        });
      } else if (e.key === "Enter") {
        const target = options[activeIndex];
        if (target && !target.disabled) {
          e.preventDefault();
          e.stopPropagation();
          onChange(target.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      } else if (e.key === "Tab") {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);
    window.addEventListener("keydown", handleKeyDownCapture, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("keydown", handleKeyDownCapture, true);
    };
  }, [open, options, value, activeIndex, onChange, computeCoords]);

  const sizeStyles = {
    xs: "h-7 px-2 text-[11px] rounded-md gap-1.5",
    sm: "h-8 px-2.5 text-xs rounded-lg gap-2",
    md: "h-9 px-3 text-xs rounded-xl gap-2",
  }[size];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        className={`inline-flex items-center justify-between bg-[var(--bg-canvas)] border text-[var(--text-primary)] font-mono transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-[var(--ease-fluid)] active:scale-[0.98] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/30 ${
          open
            ? "border-[var(--action-primary)]/45 bg-[var(--bg-subtle)]/75"
            : "border-[var(--border-decorative)] hover:border-[var(--border-control)]"
        } ${sizeStyles} ${className}`}
      >
        <span className="inline-flex items-center gap-2 min-w-0 flex-1 text-left">
          {selectedOption?.icon && (
            <span className="shrink-0 inline-flex items-center">{selectedOption.icon}</span>
          )}
          <span className="truncate">
            {selectedOption ? selectedOption.label : placeholder || ""}
          </span>
          {selectedOption?.badge && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-decorative)] shrink-0">
              {selectedOption.badge}
            </span>
          )}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 transition-transform duration-200 ease-[var(--ease-fluid)] ${
            open ? "rotate-180 text-[var(--action-primary)]" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {popover.rendered &&
        coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            data-state={popover.state}
            aria-label={ariaLabel}
            aria-hidden={popover.state === "closed" || undefined}
            style={{
              position: "fixed",
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              minWidth: coords.minWidth,
              maxHeight: coords.maxHeight,
              zIndex: 80,
            }}
            className={`inklore-glass-popover inklore-popover ${
              coords.openUpward ? "inklore-popover-bottom-left" : "inklore-popover-top-left"
            } overflow-y-auto rounded-xl bg-[var(--bg-surface)] border border-[var(--border-decorative)] shadow-[0_10px_28px_-6px_rgba(20,25,21,0.12),0_2px_6px_-1px_rgba(20,25,21,0.05)] p-1 space-y-0.5 text-[var(--text-primary)] ${menuClassName}`}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === activeIndex;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onMouseEnter={() => {
                    if (!opt.disabled) setActiveIndex(idx);
                  }}
                  onClick={() => {
                    if (opt.disabled) return;
                    onChange(opt.value);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs font-mono transition-colors ${
                    opt.disabled
                      ? "opacity-45 cursor-not-allowed"
                      : "cursor-pointer"
                  } ${
                    isSelected
                      ? "bg-[var(--action-primary)]/12 text-[var(--action-primary)] font-semibold"
                      : isHighlighted
                      ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                    {opt.icon && (
                      <span className="shrink-0 inline-flex items-center">{opt.icon}</span>
                    )}
                    <span className="truncate">{opt.label}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    {opt.badge && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[var(--bg-canvas)] text-[var(--text-secondary)] border border-[var(--border-decorative)]">
                        {opt.badge}
                      </span>
                    )}
                    {isSelected && (
                      <Check
                        className="w-3.5 h-3.5 text-[var(--action-primary)]"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
