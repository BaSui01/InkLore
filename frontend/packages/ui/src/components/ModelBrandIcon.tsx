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
  "bg-[var(--bg-canvas)] text-[#1E1E1E] border-[var(--border-decorative)] shadow-[0_1px_2px_rgba(24,32,26,0.04)] dark:text-white";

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
        loading="lazy"
        decoding="async"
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
        className={cn("shrink-0 select-none text-[#1E1E1E] dark:text-white", className)}
      >
        <g transform="translate(3.7565 0)">
          <path
            d="M 12.756 2.928 L 12.756 7.067 L 16.486 9.487 L 16.487 18.652 L 8.244 24 L 3.732 21.073 L 3.732 16.82 L 0 14.399 L 0 5.35 L 0.355 5.118 L 8.244 0 Z M 5.94 20.65 L 8.242 22.144 L 14.275 18.227 L 11.975 16.735 Z M 9.022 10.332 L 9.022 14.4 L 5.29 16.822 L 5.29 19.216 L 11.197 15.383 L 11.197 8.921 Z M 12.756 15.384 L 14.928 16.794 L 14.928 10.332 L 12.756 8.922 Z M 2.21 13.976 L 4.511 15.47 L 6.812 13.976 L 4.512 12.485 Z M 1.559 6.193 L 1.559 12.544 L 3.731 11.134 L 3.731 7.066 L 7.464 4.643 L 7.464 2.36 L 1.56 6.193 Z M 5.291 11.132 L 7.463 12.542 L 7.463 10.332 L 5.292 8.921 L 5.292 11.132 Z M 5.94 7.487 L 8.244 8.981 L 10.544 7.488 L 8.244 5.994 Z M 9.024 4.643 L 11.196 6.054 L 11.196 3.774 L 9.024 2.359 Z"
            fill="currentColor"
          />
        </g>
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
