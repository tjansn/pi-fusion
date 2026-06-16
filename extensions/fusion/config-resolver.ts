import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomId, nowStamp } from "./artifacts.ts";
import { chooseRunner } from "./model-routing.ts";
import type { EffectiveFusionConfig, FusionConfig, FusionRunContext, FusionRunParams, FusionRunnerPlan, FusionStagePlan } from "./types.ts";

function currentModelOrThrow(currentModelSlug: string | undefined): string {
  if (!currentModelSlug) {
    throw new Error(
      "No current model found. Pass models, judgeModel, and synthesizerModel explicitly or run pi with a selected model.",
    );
  }
  return currentModelSlug;
}

function clampPanelSize(value: number | undefined, maxPanelModels: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value)) return undefined;
  return Math.max(1, Math.min(Math.floor(value), maxPanelModels));
}

function createArtifactsDir(ctx: FusionRunContext, runId: string): string {
  const sm = ctx.sessionManager as any;
  const sessionDir = typeof sm?.getSessionDir === "function" ? sm.getSessionDir() : undefined;
  const sessionId = typeof sm?.getSessionId === "function" ? sm.getSessionId() : "ephemeral";
  const base = sessionDir || join(tmpdir(), "pi-fusion");
  return join(base, "artifacts", sessionId, "fusion", `${nowStamp()}-${runId}`);
}

function stagePlanFor(stage: FusionStagePlan["stage"], model: string, label: string, config: EffectiveFusionConfig): FusionStagePlan {
  const runner = chooseRunner(model, config);
  return { stage, model, label, runner: runner.runner, runnerModel: runner.runnerModel };
}

function buildRunnerPlan(config: EffectiveFusionConfig): FusionRunnerPlan {
  return {
    panel: config.models.map((model, index) =>
      stagePlanFor(
        "panel",
        model,
        config.models.filter((m) => m === model).length > 1 ? `${model} #${index + 1}` : model,
        config,
      ),
    ),
    judge: stagePlanFor("judge", config.judgeModel, `judge: ${config.judgeModel}`, config),
    synthesis: stagePlanFor("synthesis", config.synthesizerModel, `synthesizer: ${config.synthesizerModel}`, config),
  };
}

function normalizeToolList(value: string[] | undefined, fallback: string[]): string[] {
  const list = value ?? fallback;
  return Array.from(new Set(list.map((tool) => tool.trim()).filter(Boolean).filter((tool) => tool !== "pi_fusion" && tool !== "fusion")));
}

export function resolveEffectiveConfig(params: FusionRunParams, ctx: FusionRunContext): EffectiveFusionConfig {
  const base: FusionConfig = ctx.config;
  const current = ctx.currentModelSlug;
  const maxPanelModels = Math.max(1, Math.min(8, base.maxPanelModels));
  const requestedModels = params.models?.map((m) => m.trim()).filter(Boolean);
  const configuredModels = base.panelModels.map((m) => m.trim()).filter(Boolean);
  const requestedPanelSize = clampPanelSize(params.panelSize, maxPanelModels);
  const warnings: string[] = [];

  if (params.panelSize !== undefined && requestedPanelSize !== params.panelSize) {
    warnings.push(`Requested panelSize ${params.panelSize} was clamped to ${requestedPanelSize}.`);
  }

  let models: string[];
  let source: "tool_models" | "config_models" | "current_model";
  if (requestedModels?.length) {
    source = "tool_models";
    models = requestedModels;
    if (requestedPanelSize !== undefined && requestedPanelSize !== models.length) {
      warnings.push(`Explicit models override panelSize: using ${models.length} supplied model(s).`);
    }
  } else if (configuredModels.length) {
    source = "config_models";
    const size = requestedPanelSize ?? configuredModels.length;
    models = configuredModels.slice(0, size);
    if (requestedPanelSize !== undefined && requestedPanelSize > configuredModels.length) {
      warnings.push(`panelSize requested ${requestedPanelSize} model(s), but config only defines ${configuredModels.length}; using configured list.`);
    }
  } else {
    source = "current_model";
    const size = requestedPanelSize ?? Math.min(base.defaultPanelSize, maxPanelModels);
    models = new Array(size).fill(currentModelOrThrow(current));
    if (size > 1) warnings.push("No explicit Fusion panel models configured; repeating the current model. Set models/panelModels for true model diversity.");
  }

  if (models.length < 1) throw new Error("Fusion needs at least one panel model.");
  if (models.length > maxPanelModels) {
    throw new Error(`Fusion panel has ${models.length} models; max is ${maxPanelModels}.`);
  }

  const runId = randomId();
  const cwd = params.cwd ? resolve(ctx.cwd, params.cwd) : ctx.cwd;
  const maxConcurrency = Math.max(1, Math.min(params.maxConcurrency ?? base.maxConcurrency, models.length));
  const childRunner = params.childRunner ?? base.childRunner;
  const anthropicRunner = params.anthropicRunner ?? base.anthropicRunner;
  const defaultStageModel = childRunner === "claude" ? models[0] : current ?? models[0];
  const judgeModel = params.judgeModel ?? base.judgeModel ?? defaultStageModel;
  const synthesizerModel = params.synthesizerModel ?? base.synthesizerModel ?? params.judgeModel ?? base.judgeModel ?? defaultStageModel;

  const effective = {
    ...base,
    panelTools: normalizeToolList(params.tools ?? params.panelTools, base.panelTools),
    judgeTools: normalizeToolList(params.judgeTools, base.judgeTools),
    synthesisTools: normalizeToolList(params.synthesisTools, base.synthesisTools),
    childExtensions: Array.from(new Set([...(base.childExtensions ?? []), ...(params.childExtensions ?? [])].map((p) => p.trim()).filter(Boolean))),
    childRunner,
    anthropicRunner,
    claudeCommand: params.claudeCommand?.trim() || base.claudeCommand,
    claudePermissionMode: params.claudePermissionMode?.trim() || base.claudePermissionMode,
    thinking: params.thinking ?? base.thinking,
    panelSystemPrompt: params.panelSystemPrompt ?? base.panelSystemPrompt,
    judgeSystemPrompt: params.judgeSystemPrompt ?? base.judgeSystemPrompt,
    synthesisSystemPrompt: params.synthesisSystemPrompt ?? base.synthesisSystemPrompt,
    maxConcurrency,
    childTimeoutMs: params.timeoutMs ?? base.childTimeoutMs,
    models,
    judgeModel,
    synthesizerModel,
    presetName: params.presetName,
    modelPlan: {
      source,
      requestedPanelSize,
      panelSize: models.length,
      panelModels: models,
      judgeModel,
      synthesizerModel,
      warnings,
    },
    stagePlan: undefined as unknown as FusionRunnerPlan,
    cwd,
    runId,
    artifactsDir: createArtifactsDir(ctx, runId),
    startedAt: Date.now(),
  } as EffectiveFusionConfig;
  effective.stagePlan = buildRunnerPlan(effective);
  return effective;
}

export async function ensureArtifactsDir(config: EffectiveFusionConfig): Promise<void> {
  await mkdir(config.artifactsDir, { recursive: true });
}
