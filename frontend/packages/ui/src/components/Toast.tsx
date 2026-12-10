import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { useTranslation } from "@inklore/i18n";
import { cn } from "../utils/cn";

export type ToastVariant = "success" | "error" | "warning" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  title: string;
  description?: string;
  variant?: ToastVariant;
  durationMs?: number;
  action?: ToastAction;
}

export interface ToastItem extends ToastOptions {
  id: string;
  variant: ToastVariant;
  durationMs: number;
  createdAt: number;
}

type ShorthandToastInput = Omit<ToastOptions, "variant">;

export interface ToastShorthand {
  (title: string, options?: Omit<ToastOptions, "title" | "variant">): string;
  (options: ShorthandToastInput): string;
}

export interface ToastContextValue {
  toast: (options: ToastOptions) => string;
  success: ToastShorthand;
  error: ToastShorthand;
  warning: ToastShorthand;
  info: ToastShorthand;
  dismiss: (id: string) => void;
  dismissAll: () => void;
}

export interface ToastProviderProps {
  children: React.ReactNode;
  defaultDurationMs?: number;
  maxToasts?: number;
}

const DEFAULT_DURATION_MS = 4200;
const DEFAULT_MAX_TOASTS = 5;

const noop = () => {};
const noopToast = () => "";

const FALLBACK_TOAST_CONTEXT: ToastContextValue = {
  toast: noopToast,
  success: noopToast as ToastShorthand,
  error: noopToast as ToastShorthand,
  warning: noopToast as ToastShorthand,
  info: noopToast as ToastShorthand,
  dismiss: noop,
  dismissAll: noop,
};

const ToastContext = createContext<ToastContextValue | null>(null);

const VARIANT_STYLES: Record<
  ToastVariant,
  {
    iconColor: string;
    accentBar: string;
    borderAccent: string;
  }
> = {
  success: {
    iconColor: "text-[var(--status-success)]",
    accentBar: "bg-[var(--status-success)]",
    borderAccent: "border-[var(--status-success)]/30",
  },
  error: {
    iconColor: "text-[var(--status-danger)]",
    accentBar: "bg-[var(--status-danger)]",
    borderAccent: "border-[var(--status-danger)]/35",
  },
  warning: {
    iconColor: "text-[var(--status-warning)]",
    accentBar: "bg-[var(--status-warning)]",
    borderAccent: "border-[var(--status-warning)]/35",
  },
  info: {
    iconColor: "text-[var(--status-info)]",
    accentBar: "bg-[var(--status-info)]",
    borderAccent: "border-[var(--status-info)]/30",
  },
};

function renderVariantIcon(variant: ToastVariant) {
  const iconClass = cn("w-4.5 h-4.5 shrink-0", VARIANT_STYLES[variant].iconColor);
  switch (variant) {
    case "success":
      return <CheckCircle2 className={iconClass} aria-hidden="true" />;
    case "error":
      return <AlertCircle className={iconClass} aria-hidden="true" />;
    case "warning":
      return <AlertTriangle className={iconClass} aria-hidden="true" />;
    case "info":
    default:
      return <Info className={iconClass} aria-hidden="true" />;
  }
}

interface ToastCardProps {
  item: ToastItem;
  dismissLabel: string;
  onDismiss: (id: string) => void;
}

function ToastCard({ item, dismissLabel, onDismiss }: ToastCardProps) {
  const hasAutoDismiss = item.durationMs > 0 && Number.isFinite(item.durationMs);
  const [progressStarted, setProgressStarted] = useState(false);

  useEffect(() => {
    if (!hasAutoDismiss) return;

    const timer = setTimeout(() => {
      onDismiss(item.id);
    }, item.durationMs);

    const frame = requestAnimationFrame(() => {
      setProgressStarted(true);
    });

    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [hasAutoDismiss, item.durationMs, item.id, onDismiss]);

  const variantStyle = VARIANT_STYLES[item.variant];

  return (
    <div
      role={item.variant === "error" ? "alert" : "status"}
      aria-live={item.variant === "error" ? "assertive" : "polite"}
      className={cn(
        "pointer-events-auto inklore-toast-enter inklore-glass relative overflow-hidden rounded-2xl border bg-[var(--bg-surface)]/92 backdrop-blur-2xl saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_18px_44px_-12px_rgba(0,0,0,0.34)] text-[var(--text-primary)]",
        "border-[var(--border-decorative)]",
        variantStyle.borderAccent
      )}
    >
      <div className="flex items-start gap-3 px-3.5 py-3">
        <div className="pt-0.5 shrink-0">{renderVariantIcon(item.variant)}</div>

        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium leading-snug text-[var(--text-primary)] break-words">
            {item.title}
          </p>
          {item.description && (
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)] break-words">
              {item.description}
            </p>
          )}
          {item.action && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => {
                  item.action?.onClick();
                  onDismiss(item.id);
                }}
                className="inline-flex items-center min-h-[30px] px-2.5 py-1 rounded-md text-xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--border-decorative)]/70 text-[var(--text-primary)] border border-[var(--border-decorative)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                {item.action.label}
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          aria-label={dismissLabel}
          className="min-w-[36px] min-h-[36px] w-9 h-9 -mr-1.5 -mt-1 flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {hasAutoDismiss && (
        <div className="h-[2px] w-full bg-[var(--bg-subtle)]/70 overflow-hidden">
          <div
            className={cn("h-full w-full origin-left", variantStyle.accentBar)}
            style={{
              transform: progressStarted ? "scaleX(0)" : "scaleX(1)",
              transition: `transform ${item.durationMs}ms linear`,
            }}
          />
        </div>
      )}
    </div>
  );
}

export function ToastProvider({
  children,
  defaultDurationMs = DEFAULT_DURATION_MS,
  maxToasts = DEFAULT_MAX_TOASTS,
}: ToastProviderProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const dismissAll = useCallback(() => {
    setItems([]);
  }, []);

  const toast = useCallback(
    (options: ToastOptions): string => {
      seqRef.current += 1;
      const id = `inklore-toast-${Date.now()}-${seqRef.current}`;
      const nextItem: ToastItem = {
        ...options,
        id,
        variant: options.variant ?? "info",
        durationMs: options.durationMs ?? defaultDurationMs,
        createdAt: Date.now(),
      };

      setItems((prev) => {
        const next = [...prev, nextItem];
        if (next.length > maxToasts) {
          return next.slice(next.length - maxToasts);
        }
        return next;
      });

      return id;
    },
    [defaultDurationMs, maxToasts]
  );

  const makeShorthand = useCallback(
    (variant: ToastVariant): ToastShorthand => {
      return ((
        titleOrOptions: string | ShorthandToastInput,
        options?: Omit<ToastOptions, "title" | "variant">
      ): string => {
        if (typeof titleOrOptions === "string") {
          return toast({
            ...options,
            title: titleOrOptions,
            variant,
          });
        }
        return toast({
          ...titleOrOptions,
          variant,
        });
      }) as ToastShorthand;
    },
    [toast]
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      toast,
      success: makeShorthand("success"),
      error: makeShorthand("error"),
      warning: makeShorthand("warning"),
      info: makeShorthand("info"),
      dismiss,
      dismissAll,
    }),
    [toast, makeShorthand, dismiss, dismissAll]
  );

  const dismissLabel = t("ui.dismiss");

  const toastViewport = (
    <div
      aria-live="polite"
      className="fixed z-[90] top-3 left-1/2 -translate-x-1/2 sm:left-auto sm:right-4 sm:top-4 sm:translate-x-0 w-[calc(100vw-1.5rem)] max-w-sm flex flex-col gap-2 pointer-events-none"
    >
      {items.map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          dismissLabel={dismissLabel}
          onDismiss={dismiss}
        />
      ))}
    </div>
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {typeof document !== "undefined" ? createPortal(toastViewport, document.body) : toastViewport}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return FALLBACK_TOAST_CONTEXT;
  }
  return ctx;
}
