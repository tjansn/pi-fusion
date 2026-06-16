import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AnthropicRunnerPreference, ChildRunnerPreference, FusionConfig } from "./types.ts";

export const DEFAULT_FUSION_CONFIG: FusionConfig = {
  // Empty means: repeat the caller's current model `defaultPanelSize` times.
  panelModels: [],
  defaultPanelSize: 3,
  judgeModel: undefined,
  synthesizerModel: undefined,

  // Web tool names match pi-web-access. Unknown tool names are harmless when
  // pi-web-access is not installed; child pi processes will simply run with the
  // tools that do exist. Keep defaults read-only: add `bash` explicitly if you
  // want panelists to execute shell commands.
  panelTools: ["read", "grep", "find", "ls", "web_search", "fetch_content", "get_search_content", "code_search"],
  judgeTools: ["read", "grep", "find", "ls", "web_search", "fetch_content", "get_search_content", "code_search"],
  synthesisTools: [],
  childExtensions: [],
  childRunner: "auto",
  anthropicRunner: "auto",
  claudeCommand: "claude",
  claudePermissionMode: undefined,
  codexCommand: "codex",
  ollamaCommand: "ollama",

  maxPanelModels: 8,
  maxConcurrency: 4,
  childTimeoutMs: 15 * 60 * 1000,
  confirmBeforeRun: true,
  startupUi: false,
  maxResponseCharsForJudge: 50_000,
  maxResponseCharsForSynthesis: 50_000,
  maxStoredResponseChars: 80_000,
  blockedDomains: [],
  panelSystemPrompt: undefined,
  judgeSystemPrompt: undefined,
  synthesisSystemPrompt: undefined,
  thinking: undefined,
};

function getUserAgentDir(): string {
  try {
    return getAgentDir();
  } catch {
    return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  }
}

function asStringArray(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((v) => v.trim()).filter(Boolean);
  }
  return undefined;
}

function asPositiveInteger(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number.parseInt(value, 10);
  return undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function asChildRunnerPreference(value: unknown): ChildRunnerPreference | undefined {
  const normalized = asString(value)?.toLowerCase();
  return normalized === "auto" || normalized === "pi" || normalized === "claude" || normalized === "codex" || normalized === "ollama"
    ? normalized
    : undefined;
}

function asAnthropicRunnerPreference(value: unknown): AnthropicRunnerPreference | undefined {
  const normalized = asString(value)?.toLowerCase();
  return normalized === "auto" || normalized === "pi" || normalized === "claude" ? normalized : undefined;
}

function readJsonFile(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch (error) {
    throw new Error(`Invalid pi-fusion config ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function applyConfigObject(base: FusionConfig, raw: Record<string, unknown>): FusionConfig {
  const next: FusionConfig = { ...base };

  const panelModels = asStringArray(raw.panelModels ?? raw.models ?? raw.analysis_models);
  if (panelModels) next.panelModels = panelModels;

  const panelTools = asStringArray(raw.panelTools ?? raw.tools);
  if (panelTools) next.panelTools = panelTools;

  const judgeTools = asStringArray(raw.judgeTools);
  if (judgeTools) next.judgeTools = judgeTools;

  const synthesisTools = asStringArray(raw.synthesisTools ?? raw.synthesizerTools);
  if (synthesisTools) next.synthesisTools = synthesisTools;

  const blockedDomains = asStringArray(raw.blockedDomains ?? raw.excludedDomains ?? raw.blocked_domains);
  if (blockedDomains) next.blockedDomains = blockedDomains;

  const childExtensions = asStringArray(raw.childExtensions ?? raw.extensions ?? raw.child_extensions);
  if (childExtensions) next.childExtensions = childExtensions;

  const defaultPanelSize = asPositiveInteger(raw.defaultPanelSize);
  if (defaultPanelSize) next.defaultPanelSize = Math.min(defaultPanelSize, next.maxPanelModels);

  const maxPanelModels = asPositiveInteger(raw.maxPanelModels);
  if (maxPanelModels) next.maxPanelModels = Math.max(1, Math.min(8, maxPanelModels));

  const maxConcurrency = asPositiveInteger(raw.maxConcurrency);
  if (maxConcurrency) next.maxConcurrency = Math.max(1, maxConcurrency);

  const childTimeoutMs = asPositiveInteger(raw.childTimeoutMs);
  if (childTimeoutMs) next.childTimeoutMs = childTimeoutMs;

  const confirmBeforeRun = asBoolean(raw.confirmBeforeRun ?? raw.confirm_before_run);
  if (confirmBeforeRun !== undefined) next.confirmBeforeRun = confirmBeforeRun;

  const startupUi = asBoolean(raw.startupUi ?? raw.startupUI ?? raw.startup_ui);
  if (startupUi !== undefined) next.startupUi = startupUi;

  const maxResponseCharsForJudge = asPositiveInteger(raw.maxResponseCharsForJudge);
  if (maxResponseCharsForJudge) next.maxResponseCharsForJudge = maxResponseCharsForJudge;

  const maxResponseCharsForSynthesis = asPositiveInteger(raw.maxResponseCharsForSynthesis);
  if (maxResponseCharsForSynthesis) next.maxResponseCharsForSynthesis = maxResponseCharsForSynthesis;

  const maxStoredResponseChars = asPositiveInteger(raw.maxStoredResponseChars);
  if (maxStoredResponseChars) next.maxStoredResponseChars = maxStoredResponseChars;

  next.judgeModel = asString(raw.judgeModel ?? raw.model) ?? next.judgeModel;
  next.synthesizerModel = asString(raw.synthesizerModel ?? raw.synthesisModel) ?? next.synthesizerModel;
  next.childRunner = asChildRunnerPreference(raw.childRunner ?? raw.runner) ?? next.childRunner;
  next.anthropicRunner = asAnthropicRunnerPreference(raw.anthropicRunner ?? raw.anthropic_runner) ?? next.anthropicRunner;
  next.claudeCommand = asString(raw.claudeCommand ?? raw.claude_command) ?? next.claudeCommand;
  next.claudePermissionMode = asString(raw.claudePermissionMode ?? raw.claude_permission_mode) ?? next.claudePermissionMode;
  next.codexCommand = asString(raw.codexCommand ?? raw.codex_command) ?? next.codexCommand;
  next.ollamaCommand = asString(raw.ollamaCommand ?? raw.ollama_command) ?? next.ollamaCommand;
  next.panelSystemPrompt = asString(raw.panelSystemPrompt) ?? next.panelSystemPrompt;
  next.judgeSystemPrompt = asString(raw.judgeSystemPrompt) ?? next.judgeSystemPrompt;
  next.synthesisSystemPrompt = asString(raw.synthesisSystemPrompt) ?? next.synthesisSystemPrompt;
  next.thinking = asString(raw.thinking) ?? next.thinking;

  next.defaultPanelSize = Math.max(1, Math.min(next.defaultPanelSize, next.maxPanelModels));
  next.maxConcurrency = Math.max(1, Math.min(next.maxConcurrency, next.maxPanelModels));
  return next;
}

function applyEnvConfig(base: FusionConfig): FusionConfig {
  const envConfig: Record<string, unknown> = {};
  if (process.env.PI_FUSION_MODELS) envConfig.panelModels = process.env.PI_FUSION_MODELS;
  if (process.env.PI_FUSION_PANEL_SIZE) envConfig.defaultPanelSize = process.env.PI_FUSION_PANEL_SIZE;
  if (process.env.PI_FUSION_DEFAULT_PANEL_SIZE) envConfig.defaultPanelSize = process.env.PI_FUSION_DEFAULT_PANEL_SIZE;
  if (process.env.PI_FUSION_JUDGE_MODEL) envConfig.judgeModel = process.env.PI_FUSION_JUDGE_MODEL;
  if (process.env.PI_FUSION_SYNTHESIZER_MODEL) envConfig.synthesizerModel = process.env.PI_FUSION_SYNTHESIZER_MODEL;
  if (process.env.PI_FUSION_TOOLS) envConfig.panelTools = process.env.PI_FUSION_TOOLS;
  if (process.env.PI_FUSION_JUDGE_TOOLS) envConfig.judgeTools = process.env.PI_FUSION_JUDGE_TOOLS;
  if (process.env.PI_FUSION_SYNTHESIS_TOOLS) envConfig.synthesisTools = process.env.PI_FUSION_SYNTHESIS_TOOLS;
  if (process.env.PI_FUSION_MAX_CONCURRENCY) envConfig.maxConcurrency = process.env.PI_FUSION_MAX_CONCURRENCY;
  if (process.env.PI_FUSION_TIMEOUT_MS) envConfig.childTimeoutMs = process.env.PI_FUSION_TIMEOUT_MS;
  if (process.env.PI_FUSION_CONFIRM_BEFORE_RUN) envConfig.confirmBeforeRun = process.env.PI_FUSION_CONFIRM_BEFORE_RUN;
  if (process.env.PI_FUSION_AUTO_APPROVE) envConfig.confirmBeforeRun = "false";
  if (process.env.PI_FUSION_STARTUP_UI) envConfig.startupUi = process.env.PI_FUSION_STARTUP_UI;
  if (process.env.PI_FUSION_NO_STARTUP_UI) envConfig.startupUi = "false";
  if (process.env.PI_FUSION_BLOCKED_DOMAINS) envConfig.blockedDomains = process.env.PI_FUSION_BLOCKED_DOMAINS;
  if (process.env.PI_FUSION_CHILD_EXTENSIONS) envConfig.childExtensions = process.env.PI_FUSION_CHILD_EXTENSIONS;
  if (process.env.PI_FUSION_CHILD_RUNNER) envConfig.childRunner = process.env.PI_FUSION_CHILD_RUNNER;
  if (process.env.PI_FUSION_ANTHROPIC_RUNNER) envConfig.anthropicRunner = process.env.PI_FUSION_ANTHROPIC_RUNNER;
  if (process.env.PI_FUSION_CLAUDE_COMMAND) envConfig.claudeCommand = process.env.PI_FUSION_CLAUDE_COMMAND;
  if (process.env.PI_FUSION_CLAUDE_PERMISSION_MODE) envConfig.claudePermissionMode = process.env.PI_FUSION_CLAUDE_PERMISSION_MODE;
  if (process.env.PI_FUSION_CODEX_COMMAND) envConfig.codexCommand = process.env.PI_FUSION_CODEX_COMMAND;
  if (process.env.PI_FUSION_OLLAMA_COMMAND) envConfig.ollamaCommand = process.env.PI_FUSION_OLLAMA_COMMAND;
  if (process.env.PI_FUSION_THINKING) envConfig.thinking = process.env.PI_FUSION_THINKING;
  return applyConfigObject(base, envConfig);
}

export interface ConfigLoadContext {
  cwd: string;
  isProjectTrusted?: () => boolean;
}

export function loadFusionConfig(ctx: ConfigLoadContext): FusionConfig {
  let config: FusionConfig = { ...DEFAULT_FUSION_CONFIG };

  const globalPath = join(getUserAgentDir(), "fusion.json");
  const globalConfig = readJsonFile(globalPath);
  if (globalConfig) config = applyConfigObject(config, globalConfig);

  const projectPath = join(ctx.cwd, ".pi", "fusion.json");
  const projectTrusted = ctx.isProjectTrusted?.() ?? false;
  if (projectTrusted) {
    const projectConfig = readJsonFile(projectPath);
    if (projectConfig) config = applyConfigObject(config, projectConfig);
  }

  config = applyEnvConfig(config);
  config.defaultPanelSize = Math.max(1, Math.min(config.defaultPanelSize, config.maxPanelModels));
  config.maxConcurrency = Math.max(1, Math.min(config.maxConcurrency, config.maxPanelModels));
  return config;
}

export const __test__ = { applyConfigObject, asStringArray };
