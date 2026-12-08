import { Cpu } from "lucide-react";
import { cn } from "../utils/cn";

import openaiSvg from "@lobehub/icons-static-svg/icons/openai.svg";
import claudeColorSvg from "@lobehub/icons-static-svg/icons/claude-color.svg";
import geminiColorSvg from "@lobehub/icons-static-svg/icons/gemini-color.svg";
import googleColorSvg from "@lobehub/icons-static-svg/icons/google-color.svg";
import deepseekColorSvg from "@lobehub/icons-static-svg/icons/deepseek-color.svg";
import qwenColorSvg from "@lobehub/icons-static-svg/icons/qwen-color.svg";
import metaColorSvg from "@lobehub/icons-static-svg/icons/meta-color.svg";
import mistralColorSvg from "@lobehub/icons-static-svg/icons/mistral-color.svg";
import grokSvg from "@lobehub/icons-static-svg/icons/grok.svg";
import cohereColorSvg from "@lobehub/icons-static-svg/icons/cohere-color.svg";
import voyageColorSvg from "@lobehub/icons-static-svg/icons/voyage-color.svg";
import zhipuColorSvg from "@lobehub/icons-static-svg/icons/zhipu-color.svg";
import moonshotSvg from "@lobehub/icons-static-svg/icons/moonshot.svg";
import doubaoColorSvg from "@lobehub/icons-static-svg/icons/doubao-color.svg";
import minimaxColorSvg from "@lobehub/icons-static-svg/icons/minimax-color.svg";
import wenxinColorSvg from "@lobehub/icons-static-svg/icons/wenxin-color.svg";
import hunyuanColorSvg from "@lobehub/icons-static-svg/icons/hunyuan-color.svg";
import sparkColorSvg from "@lobehub/icons-static-svg/icons/spark-color.svg";
import stepfunColorSvg from "@lobehub/icons-static-svg/icons/stepfun-color.svg";
import baichuanColorSvg from "@lobehub/icons-static-svg/icons/baichuan-color.svg";
import yiSvg from "@lobehub/icons-static-svg/icons/yi.svg";
import siliconcloudColorSvg from "@lobehub/icons-static-svg/icons/siliconcloud-color.svg";
import openrouterColorSvg from "@lobehub/icons-static-svg/icons/openrouter-color.svg";
import groqSvg from "@lobehub/icons-static-svg/icons/groq.svg";
import perplexityColorSvg from "@lobehub/icons-static-svg/icons/perplexity-color.svg";
import ollamaSvg from "@lobehub/icons-static-svg/icons/ollama.svg";
import azureColorSvg from "@lobehub/icons-static-svg/icons/azure-color.svg";
import bedrockColorSvg from "@lobehub/icons-static-svg/icons/bedrock-color.svg";
import vertexaiColorSvg from "@lobehub/icons-static-svg/icons/vertexai-color.svg";
import huggingfaceColorSvg from "@lobehub/icons-static-svg/icons/huggingface-color.svg";

export type ModelBrand =
  | "openai"
  | "anthropic"
  | "gemini"
  | "google"
  | "deepseek"
  | "qwen"
  | "llama"
  | "mistral"
  | "grok"
  | "cohere"
  | "voyage"
  | "zhipu"
  | "kimi"
  | "doubao"
  | "minimax"
  | "wenxin"
  | "hunyuan"
  | "spark"
  | "stepfun"
  | "baichuan"
  | "yi"
  | "siliconflow"
  | "openrouter"
  | "groq"
  | "perplexity"
  | "ollama"
  | "azure"
  | "bedrock"
  | "vertex"
  | "huggingface"
  | "typesafe"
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
  if (tokens.includes("vertex")) {
    return "vertex";
  }
  if (tokens.includes("bedrock")) {
    return "bedrock";
  }
  if (tokens.includes("azure")) {
    return "azure";
  }
  if (tokens.includes("openrouter")) {
    return "openrouter";
  }
  if (tokens.includes("siliconflow") || tokens.includes("siliconcloud")) {
    return "siliconflow";
  }
  if (
    tokens.includes("gemini") ||
    tokens.includes("gemma") ||
    tokens.includes("imagen") ||
    tokens.includes("veo") ||
    tokens.includes("interactions")
  ) {
    return "gemini";
  }
  if (tokens.includes("google")) {
    return "google";
  }
  if (tokens.includes("claude") || tokens.includes("anthropic")) {
    return "anthropic";
  }
  if (tokens.includes("deepseek")) {
    return "deepseek";
  }
  if (
    tokens.includes("qwen") ||
    tokens.includes("tongyi") ||
    tokens.includes("alibaba") ||
    tokens.includes("dashscope")
  ) {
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
  if (tokens.includes("groq")) {
    return "groq";
  }
  if (tokens.includes("cohere") || tokens.includes("command-r")) {
    return "cohere";
  }
  if (tokens.includes("voyage")) {
    return "voyage";
  }
  if (
    tokens.includes("zhipu") ||
    tokens.includes("chatglm") ||
    /\bglm[-_\s]?\d/.test(tokens)
  ) {
    return "zhipu";
  }
  if (tokens.includes("kimi") || tokens.includes("moonshot")) {
    return "kimi";
  }
  if (
    tokens.includes("doubao") ||
    tokens.includes("bytedance") ||
    tokens.includes("volcengine") ||
    /\bark\b/.test(tokens)
  ) {
    return "doubao";
  }
  if (tokens.includes("minimax") || tokens.includes("abab")) {
    return "minimax";
  }
  if (tokens.includes("wenxin") || tokens.includes("ernie") || tokens.includes("baidu")) {
    return "wenxin";
  }
  if (tokens.includes("hunyuan") || tokens.includes("tencent")) {
    return "hunyuan";
  }
  if (tokens.includes("spark") || tokens.includes("iflytek")) {
    return "spark";
  }
  if (tokens.includes("stepfun") || /\bstep[-_\s]?\d/.test(tokens)) {
    return "stepfun";
  }
  if (tokens.includes("baichuan")) {
    return "baichuan";
  }
  if (tokens.includes("01.ai") || /\byi[-_\s]/.test(tokens)) {
    return "yi";
  }
  if (tokens.includes("perplexity") || tokens.includes("sonar")) {
    return "perplexity";
  }
  if (tokens.includes("ollama")) {
    return "ollama";
  }
  if (tokens.includes("huggingface") || tokens.includes("hugging-face")) {
    return "huggingface";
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

interface BrandAsset {
  src: string;
  isMonochrome?: boolean;
}

const BRAND_ASSETS: Partial<Record<ModelBrand, BrandAsset>> = {
  openai: { src: openaiSvg, isMonochrome: true },
  anthropic: { src: claudeColorSvg },
  gemini: { src: geminiColorSvg },
  google: { src: googleColorSvg },
  deepseek: { src: deepseekColorSvg },
  qwen: { src: qwenColorSvg },
  llama: { src: metaColorSvg },
  mistral: { src: mistralColorSvg },
  grok: { src: grokSvg, isMonochrome: true },
  cohere: { src: cohereColorSvg },
  voyage: { src: voyageColorSvg },
  zhipu: { src: zhipuColorSvg },
  kimi: { src: moonshotSvg, isMonochrome: true },
  doubao: { src: doubaoColorSvg },
  minimax: { src: minimaxColorSvg },
  wenxin: { src: wenxinColorSvg },
  hunyuan: { src: hunyuanColorSvg },
  spark: { src: sparkColorSvg },
  stepfun: { src: stepfunColorSvg },
  baichuan: { src: baichuanColorSvg },
  yi: { src: yiSvg, isMonochrome: true },
  siliconflow: { src: siliconcloudColorSvg },
  openrouter: { src: openrouterColorSvg },
  groq: { src: groqSvg, isMonochrome: true },
  perplexity: { src: perplexityColorSvg },
  ollama: { src: ollamaSvg, isMonochrome: true },
  azure: { src: azureColorSvg },
  bedrock: { src: bedrockColorSvg },
  vertex: { src: vertexaiColorSvg },
  huggingface: { src: huggingfaceColorSvg },
};

const NEUTRAL_TILE_CLASS =
  "bg-[var(--bg-canvas)] border-[var(--border-decorative)] shadow-[0_1px_2px_rgba(24,32,26,0.04)]";

const TYPESAFE_TILE_CLASS =
  "bg-[#0F766E]/10 text-[#0F766E] border-[#0F766E]/25 dark:bg-[#14B8A6]/15 dark:text-[#5EEAD4]";

const GENERIC_TILE_CLASS =
  "bg-[var(--action-primary)]/10 text-[var(--action-primary)] border-[var(--action-primary)]/20";

function BrandGraphic({
  brand,
  size,
  className,
}: {
  brand: ModelBrand;
  size: number;
  className?: string;
}) {
  const asset = BRAND_ASSETS[brand];
  if (asset) {
    return (
      <img
        src={asset.src}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        draggable={false}
        style={{ width: size, height: size }}
        className={cn(
          "shrink-0 object-contain select-none",
          asset.isMonochrome && "dark:invert",
          className
        )}
      />
    );
  }

  if (brand === "typesafe") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={cn("shrink-0 text-[#0F766E] dark:text-[#5EEAD4]", className)}
      >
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
  }

  return (
    <Cpu
      width={size}
      height={size}
      aria-hidden="true"
      className={cn("shrink-0 text-[var(--action-primary)]", className)}
    />
  );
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
  const graphic = <BrandGraphic brand={brand} size={size} className={className} />;

  if (!withTile) {
    return graphic;
  }

  const tileTheme =
    brand === "typesafe"
      ? TYPESAFE_TILE_CLASS
      : brand === "generic"
      ? GENERIC_TILE_CLASS
      : NEUTRAL_TILE_CLASS;

  return (
    <span
      className={cn(
        "w-9 h-9 rounded-xl border flex items-center justify-center shrink-0",
        tileTheme,
        tileClassName
      )}
    >
      {graphic}
    </span>
  );
}
