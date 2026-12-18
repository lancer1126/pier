import type { SlashCommand, ThinkingLevel } from "../types/protocol";

export interface ThinkingLevelOption {
  value: ThinkingLevel;
  label: string;
  common: boolean;
}

/** Common levels listed first so the compact menu stays short. */
export const THINKING_LEVEL_OPTIONS: ThinkingLevelOption[] = [
  { value: "off", label: "关闭", common: true },
  { value: "low", label: "低", common: true },
  { value: "medium", label: "中", common: true },
  { value: "high", label: "高", common: true },
  { value: "minimal", label: "极简", common: false },
  { value: "xhigh", label: "超高", common: false },
  { value: "max", label: "最大", common: false },
];

export const THINKING_LEVEL_VALUES: ThinkingLevel[] =
  THINKING_LEVEL_OPTIONS.map((o) => o.value);

export const BUILTIN_COMMANDS: SlashCommand[] = [
  {
    name: "compact",
    description: "压缩当前上下文（可附带自定义指令）",
    source: "builtin",
    inputHint: "[instructions]",
  },
];

export const MODEL_PROVIDER_BADGE_FALLBACK = "pi";
