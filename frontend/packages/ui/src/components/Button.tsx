import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Copy, Loader2 } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";
import { useToast } from "./Toast";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger";
  size?: "sm" | "md" | "lg" | "icon";
  loading?: boolean;
  icon?: React.ReactNode;
  disabledReason?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "secondary",
      size = "md",
      loading = false,
      icon,
      children,
      disabled,
      disabledReason,
      title,
      ...props
    },
    ref
  ) => {
    const isDisabled = Boolean(disabled || loading);
    const resolvedTitle = title ?? (disabled && disabledReason ? disabledReason : undefined);

    const base = cn(
      "relative inline-flex items-center justify-center font-medium transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-[var(--ease-fluid)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg-surface)] disabled:opacity-50 rounded-lg select-none",
      isDisabled
        ? disabledReason && disabled
          ? "cursor-not-allowed"
          : "pointer-events-none"
        : "cursor-pointer active:scale-[0.98]"
    );

    const variants = {
      primary:
        "bg-[var(--action-primary)] text-[var(--action-on-primary)] hover:bg-[var(--action-hover)] shadow-[var(--accent-glow,0_1px_2px_rgba(0,0,0,0.05))] font-semibold",
      secondary:
        "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--border-decorative)]/70 border border-[var(--border-decorative)]",
      outline:
        "border border-[var(--border-decorative)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] hover:border-[var(--border-control)]",
      ghost:
        "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
      danger:
        "bg-[var(--status-danger)] text-white hover:opacity-90 focus-visible:ring-[var(--status-danger)] shadow-xs font-semibold",
    };

    const sizes = {
      sm: "h-8 px-2.5 text-xs",
      md: "h-9 px-4 text-sm",
      lg: "h-11 px-6 text-base",
      icon: "h-9 w-9 p-0",
    };

    const contentGaps = {
      sm: "gap-1.5",
      md: "gap-2",
      lg: "gap-2.5",
      icon: "gap-0",
    };

    return (
      <button
        ref={ref}
        className={cn(base, variants[variant], sizes[size], className)}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        title={resolvedTitle}
        {...props}
      >
        <span
          className={cn(
            "inline-flex items-center justify-center min-w-0",
            contentGaps[size],
            loading && "opacity-0 select-none"
          )}
          aria-hidden={loading || undefined}
        >
          {icon ? <span className="flex items-center shrink-0">{icon}</span> : null}
          {children}
        </span>
        {loading && (
          <span
            className="absolute inset-0 flex items-center justify-center pointer-events-none"
            aria-hidden="true"
          >
            <Loader2 className="w-4 h-4 animate-spin" />
          </span>
        )}
      </button>
    );
  }
);

Button.displayName = "Button";

export interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  size?: ButtonProps["size"];
  variant?: ButtonProps["variant"];
  className?: string;
  onCopied?: () => void;
  onCopyError?: (error: unknown) => void;
  disabled?: boolean;
  title?: string;
}

export function CopyButton({
  text,
  label,
  copiedLabel,
  size = "sm",
  variant = "outline",
  className,
  onCopied,
  onCopyError,
  disabled,
  title,
}: CopyButtonProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const idleText = label ?? t("ui.copy");
  const doneText = copiedLabel ?? t("ui.copied");
  const errorText = t("ui.copy_failed");
  const currentText = copyFailed ? errorText : copied ? doneText : idleText;

  const handleCopy = useCallback(async () => {
    if (disabled) return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else if (typeof document !== "undefined") {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        try {
          textarea.select();
          const ok = document.execCommand("copy");
          if (!ok) {
            throw new Error("execCommand copy returned false");
          }
        } finally {
          document.body.removeChild(textarea);
        }
      } else {
        throw new Error("Clipboard API unavailable");
      }
      setCopyFailed(false);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
      onCopied?.();
    } catch (err) {
      setCopied(false);
      setCopyFailed(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopyFailed(false);
        timerRef.current = null;
      }, 2200);
      if (onCopyError) {
        onCopyError(err);
      } else {
        toast.error(errorText);
      }
    }
  }, [disabled, errorText, onCopied, onCopyError, text, toast]);

  const iconSizeClass = size === "lg" ? "w-4 h-4" : "w-3.5 h-3.5";

  const morphIcon = copyFailed ? (
    <span className={cn("relative inline-flex items-center justify-center shrink-0", iconSizeClass)} aria-hidden="true">
      <AlertCircle className={cn(iconSizeClass, "text-[var(--status-danger)]")} />
    </span>
  ) : (
    <span className={cn("relative inline-flex items-center justify-center shrink-0", iconSizeClass)} aria-hidden="true">
      <Copy
        className={cn(
          iconSizeClass,
          "transition-[opacity,transform] duration-[160ms] ease-[var(--ease-fluid)]",
          copied ? "opacity-0 scale-75" : "opacity-100 scale-100"
        )}
      />
      <Check
        className={cn(
          iconSizeClass,
          "absolute inset-0 text-[var(--status-success)] transition-[opacity,transform] duration-[160ms] ease-[var(--ease-fluid)]",
          copied ? "opacity-100 scale-100" : "opacity-0 scale-75"
        )}
      />
    </span>
  );

  return (
    <Button
      type="button"
      size={size}
      variant={variant}
      disabled={disabled}
      onClick={handleCopy}
      icon={morphIcon}
      aria-label={size === "icon" ? currentText : undefined}
      title={title ?? currentText}
      className={cn(
        copied && "text-[var(--status-success)]",
        copyFailed && "text-[var(--status-danger)]",
        className
      )}
    >
      {size === "icon" ? null : currentText}
    </Button>
  );
}
