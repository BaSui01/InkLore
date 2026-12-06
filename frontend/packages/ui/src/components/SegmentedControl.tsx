import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../utils/cn";

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
  "data-testid"?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (val: T) => void;
  size?: "sm" | "md";
  fullWidth?: boolean;
  className?: string;
  ariaLabel?: string;
}

interface IndicatorRect {
  left: number;
  width: number;
  visible: boolean;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "md",
  fullWidth = false,
  className,
  ariaLabel,
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Map<T, HTMLButtonElement | null>>(new Map());
  const [indicator, setIndicator] = useState<IndicatorRect>({
    left: 0,
    width: 0,
    visible: false,
  });

  const measureIndicator = useCallback(() => {
    const activeBtn = buttonRefs.current.get(value);
    if (!activeBtn) {
      setIndicator((prev) => (prev.visible ? { left: 0, width: 0, visible: false } : prev));
      return;
    }

    const nextLeft = activeBtn.offsetLeft;
    const nextWidth = activeBtn.offsetWidth;

    setIndicator((prev) => {
      if (prev.visible && prev.left === nextLeft && prev.width === nextWidth) {
        return prev;
      }
      return { left: nextLeft, width: nextWidth, visible: true };
    });
  }, [value]);

  useLayoutEffect(() => {
    measureIndicator();

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => {
      measureIndicator();
    });

    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    const activeBtn = buttonRefs.current.get(value);
    if (activeBtn) {
      observer.observe(activeBtn);
    }

    return () => {
      observer.disconnect();
    };
  }, [measureIndicator, options, value, size, fullWidth]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const enabledOptions = options.filter((opt) => !opt.disabled);
      if (enabledOptions.length === 0) return;

      const currentIndex = enabledOptions.findIndex((opt) => opt.value === value);
      let nextIndex = -1;

      if (e.key === "ArrowRight") {
        nextIndex = currentIndex >= 0 ? (currentIndex + 1) % enabledOptions.length : 0;
      } else if (e.key === "ArrowLeft") {
        nextIndex =
          currentIndex >= 0
            ? (currentIndex - 1 + enabledOptions.length) % enabledOptions.length
            : enabledOptions.length - 1;
      } else if (e.key === "Home") {
        nextIndex = 0;
      } else if (e.key === "End") {
        nextIndex = enabledOptions.length - 1;
      }

      if (nextIndex >= 0) {
        e.preventDefault();
        const targetOption = enabledOptions[nextIndex];
        onChange(targetOption.value);
        buttonRefs.current.get(targetOption.value)?.focus();
      }
    },
    [options, value, onChange]
  );

  const sizeClasses =
    size === "sm"
      ? "min-h-[32px] px-2.5 text-xs gap-1.5"
      : "min-h-[38px] px-3.5 text-sm gap-2";

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn(
        "relative inline-flex items-center p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)] select-none",
        fullWidth && "w-full",
        className
      )}
    >
      {/* Sliding active pill */}
      {indicator.visible && (
        <span
          aria-hidden="true"
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
          }}
          className="absolute left-0 top-1 bottom-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-decorative)]/70 shadow-xs pointer-events-none transition-[transform,width] duration-200 ease-[var(--ease-snap)]"
        />
      )}

      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              if (el) {
                buttonRefs.current.set(option.value, el);
              } else {
                buttonRefs.current.delete(option.value);
              }
            }}
            type="button"
            role="tab"
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            disabled={option.disabled}
            data-testid={option["data-testid"]}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onChange(option.value);
              }
            }}
            className={cn(
              "relative z-10 inline-flex items-center justify-center font-medium rounded-lg transition-colors duration-150 active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-45 disabled:pointer-events-none",
              sizeClasses,
              fullWidth && "flex-1",
              isSelected
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            )}
          >
            {option.icon && (
              <span className="inline-flex items-center shrink-0" aria-hidden="true">
                {option.icon}
              </span>
            )}
            <span className="truncate">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
