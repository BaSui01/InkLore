import React from "react";
import { cn } from "../utils/cn";

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "text" | "rect" | "circle";
  width?: string | number;
  height?: string | number;
  lines?: number;
}

const VARIANT_CLASSES: Record<NonNullable<SkeletonProps["variant"]>, string> = {
  text: "h-4 rounded-md",
  rect: "rounded-xl",
  circle: "rounded-full",
};

export function Skeleton({
  className,
  variant = "rect",
  width,
  height,
  lines = 1,
  style,
  ...props
}: SkeletonProps) {
  const inlineStyle: React.CSSProperties = {
    ...style,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };

  if (lines > 1) {
    return (
      <div className={cn("space-y-2", className)} aria-hidden="true" {...props}>
        {Array.from({ length: lines }).map((_, idx) => {
          const isLast = idx === lines - 1;
          return (
            <div
              key={idx}
              style={inlineStyle}
              className={cn(
                "inklore-skeleton border border-[var(--border-subtle)]/60",
                VARIANT_CLASSES.text,
                isLast ? "w-3/4" : "w-full"
              )}
            />
          );
        })}
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      style={inlineStyle}
      className={cn(
        "inklore-skeleton border border-[var(--border-subtle)]/60",
        VARIANT_CLASSES[variant],
        className
      )}
      {...props}
    />
  );
}

export interface SkeletonCardProps {
  className?: string;
  lines?: number;
  showAvatar?: boolean;
  showFooter?: boolean;
}

export function SkeletonCard({
  className,
  lines = 3,
  showAvatar = false,
  showFooter = false,
}: SkeletonCardProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "inklore-glass-card rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-5 space-y-4",
        className
      )}
    >
      <div className="flex items-center gap-3">
        {showAvatar && <Skeleton variant="circle" className="w-10 h-10 shrink-0" />}
        <div className="flex-1 space-y-2">
          <Skeleton variant="text" className="h-4 w-2/5" />
          <Skeleton variant="text" className="h-3 w-1/4" />
        </div>
      </div>

      {lines > 0 && <Skeleton variant="text" lines={lines} />}

      {showFooter && (
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <Skeleton className="h-8 w-20 rounded-lg" />
          <Skeleton className="h-8 w-24 rounded-lg" />
        </div>
      )}
    </div>
  );
}

export interface SkeletonTableRowsProps {
  rows?: number;
  columns?: number;
  className?: string;
}

const CELL_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-1/3", "w-5/6"];

export function SkeletonTableRows({
  rows = 5,
  columns = 4,
  className,
}: SkeletonTableRowsProps) {
  return (
    <>
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <tr
          key={rowIdx}
          aria-hidden="true"
          className={cn("border-b border-[var(--border-subtle)] bg-transparent", className)}
        >
          {Array.from({ length: columns }).map((__, colIdx) => {
            const widthClass = CELL_WIDTHS[(rowIdx + colIdx) % CELL_WIDTHS.length];
            return (
              <td key={colIdx} className="px-4 py-3">
                <Skeleton variant="text" className={cn("h-4", widthClass)} />
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}
