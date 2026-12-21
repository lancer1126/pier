import { Sparkles } from "lucide-react";
import claudeColor from "@lobehub/icons-static-svg/icons/claude-color.svg";
import deepseekColor from "@lobehub/icons-static-svg/icons/deepseek-color.svg";
import doubaoColor from "@lobehub/icons-static-svg/icons/doubao-color.svg";
import geminiColor from "@lobehub/icons-static-svg/icons/gemini-color.svg";
import grokMono from "@lobehub/icons-static-svg/icons/grok.svg";
import kimiColor from "@lobehub/icons-static-svg/icons/kimi-color.svg";
import metaColor from "@lobehub/icons-static-svg/icons/meta-color.svg";
import minimaxColor from "@lobehub/icons-static-svg/icons/minimax-color.svg";
import mistralColor from "@lobehub/icons-static-svg/icons/mistral-color.svg";
import openaiMono from "@lobehub/icons-static-svg/icons/openai.svg";
import qwenColor from "@lobehub/icons-static-svg/icons/qwen-color.svg";
import zhipuColor from "@lobehub/icons-static-svg/icons/zhipu-color.svg";
import type { ModelInfo } from "../types/protocol";

interface BrandMatch {
  src: string;
  invertInDark?: boolean;
}

function resolveBrandIcon(model: ModelInfo | null): BrandMatch | null {
  if (!model) return null;
  const hay = `${model.provider ?? ""} ${model.id ?? ""} ${model.name ?? ""}`.toLowerCase();

  if (hay.includes("gemini") || hay.includes("google") || hay.includes("gemma")) {
    return { src: geminiColor };
  }
  if (hay.includes("claude") || hay.includes("anthropic")) {
    return { src: claudeColor };
  }
  if (
    hay.includes("openai") ||
    hay.includes("gpt") ||
    hay.includes("codex") ||
    /(^|[\s/_-])o[134]($|[\s/_.-])/.test(hay)
  ) {
    return { src: openaiMono, invertInDark: true };
  }
  if (hay.includes("deepseek")) {
    return { src: deepseekColor };
  }
  if (
    hay.includes("qwen") ||
    hay.includes("qwq") ||
    hay.includes("alibaba") ||
    hay.includes("dashscope")
  ) {
    return { src: qwenColor };
  }
  if (hay.includes("kimi") || hay.includes("moonshot")) {
    return { src: kimiColor };
  }
  if (hay.includes("glm") || hay.includes("zhipu") || hay.includes("bigmodel")) {
    return { src: zhipuColor };
  }
  if (hay.includes("grok") || hay.includes("xai") || hay.includes("x-ai")) {
    return { src: grokMono, invertInDark: true };
  }
  if (hay.includes("llama") || hay.includes("meta")) {
    return { src: metaColor };
  }
  if (
    hay.includes("mistral") ||
    hay.includes("mixtral") ||
    hay.includes("codestral") ||
    hay.includes("devstral")
  ) {
    return { src: mistralColor };
  }
  if (hay.includes("minimax") || hay.includes("abab")) {
    return { src: minimaxColor };
  }
  if (
    hay.includes("doubao") ||
    hay.includes("bytedance") ||
    hay.includes("volcengine") ||
    hay.includes("ark") ||
    hay.includes("seed")
  ) {
    return { src: doubaoColor };
  }

  return null;
}

/**
 * Official LLM brand icons sourced from `@lobehub/icons-static-svg` (tree-shaken
 * at build time — only the imported SVGs are bundled, zero runtime JS overhead).
 */
export function ModelBrandIcon({
  model,
  className = "h-3.5 w-3.5 shrink-0",
}: {
  model: ModelInfo | null;
  className?: string;
}) {
  const brand = resolveBrandIcon(model);
  if (!brand) {
    return <Sparkles className={`${className} text-muted`} />;
  }
  return (
    <img
      src={brand.src}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`${className} select-none object-contain ${
        brand.invertInDark ? "dark:invert" : ""
      }`}
    />
  );
}
