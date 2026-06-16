export const MAX_MODELS = 8;

export const WEB_ACCESS_TOOL_NAMES = new Set([
  "web_search",
  "websearch",
  "web_fetch",
  "fetch_content",
  "get_search_content",
  "code_search",
]);

export const THINKING_SUFFIX_RE = /:(off|minimal|low|medium|high|xhigh|max)$/;

export const PI_THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);

export type ThinkingEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const PI_THINKING: ThinkingEffort[] = ["off", "minimal", "low", "medium", "high", "xhigh"];
export const CLAUDE_THINKING: ThinkingEffort[] = ["low", "medium", "high", "xhigh", "max"];
export const CODEX_THINKING: ThinkingEffort[] = ["minimal", "low", "medium", "high", "xhigh"];
export const NO_THINKING: ThinkingEffort[] = ["off"];
