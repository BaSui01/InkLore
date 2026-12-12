import React from "react";
import { cn } from "../utils/cn";

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  hoverable?: boolean;
  wrapperClassName?: string;
}

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, hoverable, wrapperClassName, children, ...props }, ref) => {
    const surfaceClasses =
      "inklore-card-surface inklore-glass-card rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(24,32,26,0.04)]";

    if (!hoverable) {
      return (
        <div ref={ref} className={cn(surfaceClasses, className)} {...props}>
          {children}
        </div>
      );
    }

    return (
      <div
        ref={ref}
        className={cn("inklore-card group cursor-pointer", wrapperClassName)}
        {...props}
      >
        <div
          className={cn(
            surfaceClasses,
            "h-full transition-[border-color,box-shadow,transform] duration-150 ease-[var(--ease-fluid)] group-hover:-translate-y-0.5 group-hover:border-[var(--border-control)] group-hover:shadow-md group-active:translate-y-0 group-active:scale-[0.992] motion-reduce:transform-none motion-reduce:group-hover:translate-y-0 motion-reduce:group-active:scale-100",
            className
          )}
        >
          {children}
        </div>
      </div>
    );
  }
);
Card.displayName = "Card";

export function CardHeader({ className, children, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-4 border-b border-[var(--border-decorative)] flex items-center justify-between", className)} {...props}>{children}</div>;
}

export function CardTitle({ className, children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn("font-semibold text-base leading-none tracking-tight text-[var(--text-primary)]", className)} {...props}>{children}</h3>;
}

export function CardContent({ className, children, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-4", className)} {...props}>{children}</div>;
}
