import { commandResponds } from "./commands.ts";
import { PI_THINKING_LEVELS, THINKING_SUFFIX_RE } from "./constants.ts";
import type { ChildRunner, EffectiveFusionConfig } from "./types.ts";

export function thinkingFromModel(model: string): string | undefined {
  return model.match(THINKING_SUFFIX_RE)?.[1];
}

export function stripThinkingSuffix(model: string): string {
  return model.replace(THINKING_SUFFIX_RE, "");
}

export function withThinking(model: string, thinking?: string): string {
  if (!thinking || !PI_THINKING_LEVELS.has(thinking)) return model;
  if (THINKING_SUFFIX_RE.test(model)) return model;
  return `${model}:${thinking}`;
}

export function isAnthropicModel(model: string): boolean {
  const normalized = stripThinkingSuffix(model).toLowerCase();
  return normalized.startsWith("anthropic/") || normalized.startsWith("claude/");
}

export function normalizeClaudeModel(model: string): string {
  let normalized = stripThinkingSuffix(model.trim());
  if (normalized.toLowerCase().startsWith("anthropic/")) normalized = normalized.slice("anthropic/".length);
  if (normalized.toLowerCase().startsWith("claude/")) normalized = normalized.slice("claude/".length);
  const lower = normalized.toLowerCase();
  if (lower.startsWith("claude-") || lower.startsWith("anthropic/")) {
    if (lower.includes("opus")) return "opus";
    if (lower.includes("sonnet")) return "sonnet";
    if (lower.includes("haiku")) return "haiku";
    if (lower.includes("fable")) return "fable";
  }
  return normalized || "sonnet";
}

export function normalizeCodexModel(model: string): string {
  let normalized = stripThinkingSuffix(model.trim());
  if (normalized.toLowerCase().startsWith("codex/")) normalized = normalized.slice("codex/".length);
  if (normalized.toLowerCase().startsWith("openai-pro/")) normalized = normalized.slice("openai-pro/".length);
  if (normalized === "latest" || normalized === "pro-latest" || normalized === "latest-pro") {
    return process.env.PI_FUSION_CODEX_PRO_MODEL || process.env.CODEX_MODEL || "gpt-5.5";
  }
  return normalized || process.env.PI_FUSION_CODEX_PRO_MODEL || process.env.CODEX_MODEL || "gpt-5.5";
}

export function normalizeOllamaModel(model: string): string {
  let normalized = stripThinkingSuffix(model.trim());
  if (normalized.toLowerCase().startsWith("ollama/")) normalized = normalized.slice("ollama/".length);
  return normalized;
}

export function chooseRunner(
  model: string,
  config: Pick<EffectiveFusionConfig, "childRunner" | "anthropicRunner" | "claudeCommand" | "codexCommand" | "ollamaCommand">,
): { runner: ChildRunner; runnerModel: string } {
  const childRunner = config.childRunner;
  if (childRunner === "pi") return { runner: "pi", runnerModel: model };
  if (childRunner === "claude") return { runner: "claude", runnerModel: normalizeClaudeModel(model) };
  if (childRunner === "codex") return { runner: "codex", runnerModel: normalizeCodexModel(model) };
  if (childRunner === "ollama") return { runner: "ollama", runnerModel: normalizeOllamaModel(model) };

  const normalized = stripThinkingSuffix(model).toLowerCase();
  if (normalized.startsWith("claude/")) return { runner: "claude", runnerModel: normalizeClaudeModel(model) };
  if (normalized.startsWith("codex/") || normalized.startsWith("openai-pro/")) return { runner: "codex", runnerModel: normalizeCodexModel(model) };
  if (normalized.startsWith("ollama/")) return { runner: "ollama", runnerModel: normalizeOllamaModel(model) };

  if (isAnthropicModel(model)) {
    if (config.anthropicRunner === "pi") return { runner: "pi", runnerModel: model };
    if (config.anthropicRunner === "claude") return { runner: "claude", runnerModel: normalizeClaudeModel(model) };
    if (commandResponds(config.claudeCommand)) return { runner: "claude", runnerModel: normalizeClaudeModel(model) };
  }

  return { runner: "pi", runnerModel: model };
}

export function claudeEffort(thinking?: string): string | undefined {
  switch (thinking) {
    case "minimal":
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "xhigh":
      return "xhigh";
    case "max":
      return "max";
    default:
      return undefined;
  }
}

export function codexEffort(thinking?: string): string | undefined {
  switch (thinking) {
    case "minimal":
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "xhigh":
    case "max":
      return "high";
    default:
      return undefined;
  }
}
