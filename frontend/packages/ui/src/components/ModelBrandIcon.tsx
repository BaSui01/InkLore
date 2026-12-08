import { useId } from "react";
import { Cpu } from "lucide-react";
import { cn } from "../utils/cn";

export type ModelBrand =
  | "openai"
  | "anthropic"
  | "gemini"
  | "deepseek"
  | "typesafe"
  | "qwen"
  | "llama"
  | "mistral"
  | "grok"
  | "generic";

export interface ModelBrandIconProps {
  name?: string | null;
  provider?: string | null;
  protocol?: string | null;
  size?: number;
  withTile?: boolean;
  className?: string;
  tileClassName?: string;
}

export function resolveModelBrand({
  name,
  provider,
  protocol,
}: {
  name?: string | null;
  provider?: string | null;
  protocol?: string | null;
}): ModelBrand {
  const tokens = [name, provider, protocol]
    .filter(Boolean)
    .map((v) => String(v).toLowerCase())
    .join(" ");

  if (
    tokens.includes("jev") ||
    tokens.includes("typesafe") ||
    tokens.includes("systemone")
  ) {
    return "typesafe";
  }
  if (
    tokens.includes("gemini") ||
    tokens.includes("gemma") ||
    tokens.includes("imagen") ||
    tokens.includes("veo") ||
    tokens.includes("google") ||
    tokens.includes("interactions")
  ) {
    return "gemini";
  }
  if (tokens.includes("claude") || tokens.includes("anthropic")) {
    return "anthropic";
  }
  if (tokens.includes("deepseek")) {
    return "deepseek";
  }
  if (tokens.includes("qwen")) {
    return "qwen";
  }
  if (tokens.includes("llama") || tokens.includes("meta")) {
    return "llama";
  }
  if (
    tokens.includes("mistral") ||
    tokens.includes("mixtral") ||
    tokens.includes("codestral")
  ) {
    return "mistral";
  }
  if (tokens.includes("grok") || tokens.includes("xai")) {
    return "grok";
  }
  if (
    tokens.includes("gpt") ||
    tokens.includes("openai") ||
    tokens.includes("chatgpt") ||
    tokens.includes("dall-e") ||
    tokens.includes("whisper") ||
    tokens.includes("sora") ||
    tokens.includes("text-embedding") ||
    tokens.includes("responses") ||
    /\bo[134](?:[-_\s]|$)/.test(tokens)
  ) {
    return "openai";
  }
  return "generic";
}

const BRAND_TILE_CLASSES: Record<ModelBrand, string> = {
  openai:
    "bg-[#10A37F]/12 text-[#10A37F] border-[#10A37F]/25 dark:bg-[#10A37F]/18 dark:text-[#34D399]",
  anthropic:
    "bg-[#D97757]/12 text-[#D97757] border-[#D97757]/25 dark:bg-[#D97757]/18 dark:text-[#F09A7E]",
  gemini:
    "bg-[#4285F4]/10 text-[#4285F4] border-[#4285F4]/25 dark:bg-[#4285F4]/16 dark:text-[#8AB4F8]",
  deepseek:
    "bg-[#4D6BFE]/12 text-[#4D6BFE] border-[#4D6BFE]/25 dark:bg-[#4D6BFE]/18 dark:text-[#849BFF]",
  typesafe:
    "bg-[#0F766E]/12 text-[#0F766E] border-[#0F766E]/25 dark:bg-[#14B8A6]/16 dark:text-[#5EEAD4]",
  qwen: "bg-[#6366F1]/12 text-[#6366F1] border-[#6366F1]/25 dark:bg-[#818CF8]/18 dark:text-[#A5B4FC]",
  llama: "bg-[#0668E1]/12 text-[#0668E1] border-[#0668E1]/25 dark:bg-[#38BDF8]/16 dark:text-[#7DD3FC]",
  mistral:
    "bg-[#F97316]/12 text-[#F97316] border-[#F97316]/25 dark:bg-[#FB923C]/16 dark:text-[#FDBA74]",
  grok: "bg-[var(--bg-subtle)] text-[var(--text-primary)] border-[var(--border-decorative)]",
  generic:
    "bg-[var(--action-primary)]/10 text-[var(--action-primary)] border-[var(--action-primary)]/20",
};

function BrandSvg({
  brand,
  size,
  className,
}: {
  brand: ModelBrand;
  size: number;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const common = {
    width: size,
    height: size,
    "aria-hidden": true as const,
    className: cn("shrink-0", className),
  };

  switch (brand) {
    case "openai":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="currentColor">
          <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.896zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
        </svg>
      );

    case "anthropic":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2.25l1.28 5.2 4.18-3.36-1.95 4.98 5.34-.65-4.46 2.98L21 13.75l-5.22.84 2.86 4.48-4.78-2.39-.86 5.32-1.98-4.97-3.98 3.59.84-5.29-5.22-.84 4.61-2.35-4.46-2.98 5.34.65-1.95-4.98 4.18 3.36z" />
        </svg>
      );

    case "gemini":
      return (
        <svg {...common} viewBox="0 0 24 24">
          <defs>
            <linearGradient id={`gemini-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="52%" stopColor="#9B72CB" />
              <stop offset="100%" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            fill={`url(#gemini-${uid})`}
            d="M12 2c.38 4.96 4.04 8.62 9 9-4.96.38-8.62 4.04-9 9-.38-4.96-4.04-8.62-9-9 4.96-.38 8.62-4.04 9-9z"
          />
        </svg>
      );

    case "deepseek":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="currentColor">
          <path d="M19.8 7.6c-1.5-.3-3.1.4-4.2 1.5-.5-.9-1.4-1.6-2.6-1.8-.9-.2-1.9 0-2.7.5-.7-1.1-2-1.8-3.5-1.6-2.3.3-4.1 2.2-4.2 4.5-.2 4.2 3.3 7.8 8.4 7.8 4.8 0 8.5-3.2 9.4-7.4.3-1.4.4-2.4-.6-3.5zm-9.4 4.7a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2z" />
        </svg>
      );

    case "typesafe":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none">
          <path
            d="M12 2.75L20 7.25v9.5L12 21.25 4 16.75v-9.5L12 2.75Z"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <path
            d="M8.5 11.2L11 13.8L15.8 8.8"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "qwen":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="8.25" stroke="currentColor" strokeWidth="2.1" />
          <path
            d="M14.2 14.2L19.5 19.5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="2.6" fill="currentColor" />
        </svg>
      );

    case "llama":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none">
          <path
            d="M7.5 16.5C4.8 16.5 3 14.6 3 12c0-2.6 1.8-4.5 4.5-4.5 2.4 0 3.7 2 4.5 4.5.8 2.5 2.1 4.5 4.5 4.5 2.7 0 4.5-1.9 4.5-4.5 0-2.6-1.8-4.5-4.5-4.5-2.4 0-3.7 2-4.5 4.5-.8 2.5-2.1 4.5-4.5 4.5Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "mistral":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="currentColor">
          <rect x="3" y="4" width="4" height="4" rx="0.6" />
          <rect x="17" y="4" width="4" height="4" rx="0.6" />
          <rect x="3" y="10" width="8" height="4" rx="0.6" />
          <rect x="13" y="10" width="8" height="4" rx="0.6" />
          <rect x="3" y="16" width="4" height="4" rx="0.6" />
          <rect x="10" y="16" width="4" height="4" rx="0.6" />
          <rect x="17" y="16" width="4" height="4" rx="0.6" />
        </svg>
      );

    case "grok":
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="M7.5 16.5L16.5 7.5"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </svg>
      );

    default:
      return <Cpu width={size} height={size} aria-hidden="true" className={cn("shrink-0", className)} />;
  }
}

export function ModelBrandIcon({
  name,
  provider,
  protocol,
  size = 16,
  withTile = false,
  className,
  tileClassName,
}: ModelBrandIconProps) {
  const brand = resolveModelBrand({ name, provider, protocol });
  const colorClass =
    brand === "openai"
      ? "text-[#10A37F] dark:text-[#34D399]"
      : brand === "anthropic"
      ? "text-[#D97757]"
      : brand === "deepseek"
      ? "text-[#4D6BFE] dark:text-[#849BFF]"
      : brand === "typesafe"
      ? "text-[#0F766E] dark:text-[#5EEAD4]"
      : brand === "qwen"
      ? "text-[#6366F1] dark:text-[#A5B4FC]"
      : brand === "llama"
      ? "text-[#0668E1] dark:text-[#7DD3FC]"
      : brand === "mistral"
      ? "text-[#F97316]"
      : brand === "grok"
      ? "text-[var(--text-primary)]"
      : brand === "generic"
      ? "text-[var(--action-primary)]"
      : "";

  const svg = <BrandSvg brand={brand} size={size} className={cn(colorClass, className)} />;

  if (!withTile) {
    return svg;
  }

  return (
    <span
      className={cn(
        "w-9 h-9 rounded-xl border flex items-center justify-center shrink-0",
        BRAND_TILE_CLASSES[brand],
        tileClassName
      )}
    >
      <BrandSvg brand={brand} size={size} className={className} />
    </span>
  );
}
