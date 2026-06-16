export type FusionStage = "panel" | "judge" | "synthesis";
export type ChildRunner = "pi" | "claude" | "codex" | "ollama";
export type ChildRunnerPreference = "auto" | ChildRunner;
export type AnthropicRunnerPreference = "auto" | "pi" | "claude";
export type FusionRunStatus = "running" | "ok" | "partial" | "error";

export interface UsageStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  contextTokens: number;
  turns: number;
}

export interface ChildRunSummary {
  id: string;
  stage: FusionStage;
  model: string;
  label: string;
  runner?: ChildRunner;
  runnerModel?: string;
  status: "pending" | "running" | "ok" | "error";
  startedAt: number;
  endedAt?: number;
  elapsedMs?: number;
  exitCode?: number;
  output: string;
  outputFile?: string;
  stderr?: string;
  errorMessage?: string;
  stopReason?: string;
  sessionFile?: string;
  usage: UsageStats;
}

export interface FusionContradiction {
  topic: string;
  stances: Array<{ model: string; stance: string }>;
}

export interface FusionPartialCoverage {
  models: string[];
  point: string;
}

export interface FusionUniqueInsight {
  model: string;
  insight: string;
}

export interface FusionAnalysis {
  consensus: string[];
  contradictions: FusionContradiction[];
  partial_coverage: FusionPartialCoverage[];
  unique_insights: FusionUniqueInsight[];
  blind_spots: string[];
  synthesis_plan?: string[];
  confidence_notes?: string[];
}

export interface FusionWebAccessStatus {
  requested: boolean;
  availableToolNames: string[];
  activeToolNames: string[];
  forwardedExtensions: string[];
  /** True when at least one pi child process will receive web-capable tool names. */
  piChildNeedsWebAccess?: boolean;
  suggestion?: string;
}

export interface FusionConfig {
  panelModels: string[];
  defaultPanelSize: number;
  judgeModel?: string;
  synthesizerModel?: string;
  panelTools: string[];
  judgeTools: string[];
  synthesisTools: string[];
  childExtensions: string[];
  childRunner: ChildRunnerPreference;
  anthropicRunner: AnthropicRunnerPreference;
  claudeCommand: string;
  claudePermissionMode?: string;
  codexCommand: string;
  ollamaCommand: string;
  maxPanelModels: number;
  maxConcurrency: number;
  childTimeoutMs: number;
  confirmBeforeRun: boolean;
  startupUi: boolean;
  maxResponseCharsForJudge: number;
  maxResponseCharsForSynthesis: number;
  maxStoredResponseChars: number;
  blockedDomains: string[];
  panelSystemPrompt?: string;
  judgeSystemPrompt?: string;
  synthesisSystemPrompt?: string;
  thinking?: string;
}

export interface FusionModelPlan {
  source: "tool_models" | "config_models" | "current_model";
  requestedPanelSize?: number;
  panelSize: number;
  panelModels: string[];
  judgeModel: string;
  synthesizerModel: string;
  warnings: string[];
}

export interface FusionStagePlan {
  stage: FusionStage;
  model: string;
  label: string;
  runner: ChildRunner;
  runnerModel: string;
}

export interface FusionRunnerPlan {
  panel: FusionStagePlan[];
  judge: FusionStagePlan;
  synthesis: FusionStagePlan;
}

export interface EffectiveFusionConfig extends FusionConfig {
  models: string[];
  judgeModel: string;
  synthesizerModel: string;
  modelPlan: FusionModelPlan;
  presetName?: string;
  stagePlan: FusionRunnerPlan;
  cwd: string;
  artifactsDir: string;
  runId: string;
  startedAt: number;
}

export interface FusionRunParams {
  prompt: string;
  models?: string[];
  panelSize?: number;
  judgeModel?: string;
  synthesizerModel?: string;
  tools?: string[];
  panelTools?: string[];
  judgeTools?: string[];
  synthesisTools?: string[];
  cwd?: string;
  maxConcurrency?: number;
  timeoutMs?: number;
  thinking?: string;
  panelSystemPrompt?: string;
  judgeSystemPrompt?: string;
  synthesisSystemPrompt?: string;
  includeRawResponses?: boolean;
  /** Name of a Fusion preset to resolve and apply to model planning. */
  presetName?: string;
  childExtensions?: string[];
  childRunner?: ChildRunnerPreference;
  anthropicRunner?: AnthropicRunnerPreference;
  claudeCommand?: string;
  claudePermissionMode?: string;
}

export interface FusionRunContext {
  cwd: string;
  currentModelSlug?: string;
  sessionManager?: unknown;
  signal?: AbortSignal;
  config: FusionConfig;
  projectTrusted?: boolean;
  webAccess?: FusionWebAccessStatus;
  onUpdate?: (details: FusionRunDetails, text: string) => void;
}

export interface FusionRunDetails {
  status: FusionRunStatus;
  failure_reason?:
    | "all_panels_failed"
    | "judge_failed"
    | "synthesis_failed"
    | "unexpected_error";
  prompt: string;
  runId: string;
  startedAt: number;
  endedAt?: number;
  elapsedMs?: number;
  artifactsDir?: string;
  config?: {
    models: string[];
    judgeModel: string;
    synthesizerModel: string;
    presetName?: string;
    modelPlan?: FusionModelPlan;
    stagePlan?: FusionRunnerPlan;
    panelTools: string[];
    judgeTools: string[];
    synthesisTools: string[];
    childExtensions: string[];
    childRunner: ChildRunnerPreference;
    anthropicRunner: AnthropicRunnerPreference;
    claudeCommand: string;
    claudePermissionMode?: string;
    codexCommand?: string;
    ollamaCommand?: string;
    maxConcurrency: number;
  };
  webAccess?: FusionWebAccessStatus;
  panel: ChildRunSummary[];
  failed_models?: Array<{ model: string; label: string; error: string }>;
  analysis?: FusionAnalysis;
  judge?: ChildRunSummary;
  synthesis?: ChildRunSummary;
  usage: UsageStats;
  finalAnswer?: string;
}

export const emptyUsage = (): UsageStats => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  contextTokens: 0,
  turns: 0,
});

export function addUsage(target: UsageStats, source: Partial<UsageStats> | undefined): UsageStats {
  if (!source) return target;
  target.input += source.input ?? 0;
  target.output += source.output ?? 0;
  target.cacheRead += source.cacheRead ?? 0;
  target.cacheWrite += source.cacheWrite ?? 0;
  target.cost += source.cost ?? 0;
  target.contextTokens = Math.max(target.contextTokens, source.contextTokens ?? 0);
  target.turns += source.turns ?? 0;
  return target;
}
