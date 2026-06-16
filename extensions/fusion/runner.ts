import { join } from "node:path";
import { parseJsonObject, normalizeAnalysis } from "./analysis.ts";
import { writeTextFile, randomId } from "./artifacts.ts";
import { runChild } from "./child-runners/index.ts";
import { mapWithConcurrencyLimit } from "./concurrency.ts";
import { ensureArtifactsDir, resolveEffectiveConfig } from "./config-resolver.ts";
import {
  buildJudgePrompt,
  buildJudgeSystemPrompt,
  buildPanelSystemPrompt,
  buildSynthesisPrompt,
  buildSynthesisSystemPrompt,
} from "./prompts.ts";
import { truncateText } from "./text.ts";
import { effectiveWebAccessStatus, toolsForRunner } from "./web-tools.ts";
import type {
  ChildRunSummary,
  EffectiveFusionConfig,
  FusionAnalysis,
  FusionRunContext,
  FusionRunDetails,
  FusionRunParams,
  FusionRunStatus,
  UsageStats,
} from "./types.ts";
import { addUsage, emptyUsage } from "./types.ts";

export { truncateText } from "./text.ts";
export type { FusionRunContext, FusionRunParams } from "./types.ts";

function aggregateUsage(details: Pick<FusionRunDetails, "panel" | "judge" | "synthesis">): UsageStats {
  const usage = emptyUsage();
  for (const result of details.panel) addUsage(usage, result.usage);
  addUsage(usage, details.judge?.usage);
  addUsage(usage, details.synthesis?.usage);
  return usage;
}

function makeDetails(
  prompt: string,
  config: EffectiveFusionConfig,
  panel: ChildRunSummary[],
  extras: Partial<FusionRunDetails> = {},
): FusionRunDetails {
  const status = extras.status ?? "running";
  const now = Date.now();
  const details: FusionRunDetails = {
    status,
    prompt,
    runId: config.runId,
    startedAt: config.startedAt,
    endedAt: status === "running" ? undefined : now,
    elapsedMs: now - config.startedAt,
    artifactsDir: config.artifactsDir,
    config: {
      models: config.models,
      judgeModel: config.judgeModel,
      synthesizerModel: config.synthesizerModel,
      presetName: config.presetName,
      modelPlan: config.modelPlan,
      stagePlan: config.stagePlan,
      panelTools: config.panelTools,
      judgeTools: config.judgeTools,
      synthesisTools: config.synthesisTools,
      childExtensions: config.childExtensions,
      childRunner: config.childRunner,
      anthropicRunner: config.anthropicRunner,
      claudeCommand: config.claudeCommand,
      claudePermissionMode: config.claudePermissionMode,
      codexCommand: config.codexCommand,
      ollamaCommand: config.ollamaCommand,
      maxConcurrency: config.maxConcurrency,
    },
    webAccess: extras.webAccess,
    panel,
    judge: extras.judge,
    synthesis: extras.synthesis,
    analysis: extras.analysis,
    failed_models: extras.failed_models,
    failure_reason: extras.failure_reason,
    finalAnswer: extras.finalAnswer,
    usage: emptyUsage(),
  };
  details.usage = aggregateUsage(details);
  return details;
}

function progressText(details: FusionRunDetails): string {
  if (details.synthesis?.output?.trim()) return details.synthesis.output.trim();

  const done = details.panel.filter((r) => r.status === "ok" || r.status === "error").length;
  const ok = details.panel.filter((r) => r.status === "ok").length;
  const failed = details.panel.filter((r) => r.status === "error").length;
  const phase = details.synthesis
    ? "synthesis complete"
    : details.judge
      ? "synthesizing"
      : done === details.panel.length && details.panel.length > 0
        ? "judging"
        : "panel running";
  const webHint = details.webAccess?.suggestion ? `\n${details.webAccess.suggestion}` : "";
  return `Fusion ${phase}: panel ${done}/${details.panel.length} done (${ok} ok, ${failed} failed).${webHint}`;
}

function fallbackAnswer(prompt: string, panel: ChildRunSummary[], analysis?: FusionAnalysis): string {
  const sections = [
    "Fusion synthesis failed, but the panel produced usable output.",
    "",
    "## Original question",
    prompt,
  ];
  if (analysis) {
    sections.push("", "## Judge analysis", "", JSON.stringify(analysis, null, 2));
  }
  sections.push("", "## Panel outputs");
  for (const result of panel) {
    sections.push("", `### ${result.label}`, "", result.output || result.errorMessage || "(no output)");
  }
  return sections.join("\n");
}

function stageErrorSummary(
  stage: "judge" | "synthesis",
  plan: EffectiveFusionConfig["stagePlan"]["judge"],
  error: unknown,
): ChildRunSummary {
  const now = Date.now();
  return {
    id: `${stage}-${randomId()}`,
    stage,
    model: plan.model,
    label: plan.label,
    runner: plan.runner,
    runnerModel: plan.runnerModel,
    status: "error",
    startedAt: now,
    endedAt: now,
    elapsedMs: 0,
    output: "",
    errorMessage: error instanceof Error ? error.message : String(error),
    usage: emptyUsage(),
  };
}

function finalRunStatus(args: {
  failedModels: Array<{ model: string; label: string; error: string }>;
  judge: ChildRunSummary | undefined;
  synthesis: ChildRunSummary;
}): { status: FusionRunStatus; failure_reason?: FusionRunDetails["failure_reason"] } {
  if (args.synthesis.status !== "ok" || !args.synthesis.output.trim()) {
    return { status: "partial", failure_reason: "synthesis_failed" };
  }
  if (args.judge?.status === "error") return { status: "partial", failure_reason: "judge_failed" };
  if (args.failedModels.length > 0) return { status: "partial" };
  return { status: "ok" };
}

export async function runFusion(params: FusionRunParams, ctx: FusionRunContext): Promise<{
  finalAnswer: string;
  details: FusionRunDetails;
}> {
  if (!params.prompt?.trim()) throw new Error("Fusion prompt is required.");

  const config = resolveEffectiveConfig(params, ctx);
  const webAccess = effectiveWebAccessStatus(ctx.webAccess, config);
  await ensureArtifactsDir(config);
  await writeTextFile(join(config.artifactsDir, "prompt.md"), params.prompt);

  const panel: ChildRunSummary[] = config.stagePlan.panel.map((plan, index) => ({
    id: `panel-${index + 1}-${randomId()}`,
    stage: "panel",
    model: plan.model,
    label: plan.label,
    runner: plan.runner,
    runnerModel: plan.runnerModel,
    status: "pending",
    startedAt: config.startedAt,
    output: "",
    usage: emptyUsage(),
  }));
  const fullPanel: ChildRunSummary[] = panel.map((result) => ({ ...result }));

  const emit = (extras: Partial<FusionRunDetails> = {}) => {
    const details = makeDetails(params.prompt, config, panel, { webAccess, ...extras });
    ctx.onUpdate?.(details, progressText(details));
  };

  emit();

  await mapWithConcurrencyLimit(config.stagePlan.panel, config.maxConcurrency, async (plan, index) => {
    const existing = { ...panel[index], status: "running" as const, startedAt: Date.now(), elapsedMs: 0 };
    panel[index] = existing;
    fullPanel[index] = existing;
    emit();
    const result = await runChild({
      id: existing.id,
      stage: "panel",
      model: plan.model,
      label: plan.label,
      runner: plan.runner,
      runnerModel: plan.runnerModel,
      cwd: config.cwd,
      artifactsDir: config.artifactsDir,
      prompt: params.prompt,
      systemPrompt: buildPanelSystemPrompt(config),
      tools: toolsForRunner(config.panelTools, plan.runner, webAccess),
      timeoutMs: config.childTimeoutMs,
      thinking: config.thinking,
      signal: ctx.signal,
      childExtensions: config.childExtensions,
      projectTrusted: ctx.projectTrusted,
      onProgress(summary) {
        fullPanel[index] = summary;
        panel[index] = { ...summary, output: truncateText(summary.output, config.maxStoredResponseChars) };
        emit();
      },
    }, config);
    fullPanel[index] = result;
    panel[index] = { ...result, output: truncateText(result.output, config.maxStoredResponseChars) };
    emit();
    return result;
  });

  const successfulPanel = fullPanel.filter((result) => result.status === "ok" && result.output.trim());
  const failedModels = fullPanel
    .filter((result) => result.status === "error")
    .map((result) => ({ model: result.model, label: result.label, error: result.errorMessage ?? "unknown error" }));

  if (successfulPanel.length === 0) {
    const details = makeDetails(params.prompt, config, panel, {
      status: "error",
      webAccess,
      failure_reason: "all_panels_failed",
      failed_models: failedModels,
      finalAnswer: "Fusion failed: all panel models failed.",
    });
    ctx.onUpdate?.(details, progressText(details));
    return { finalAnswer: details.finalAnswer!, details };
  }

  let judge: ChildRunSummary | undefined;
  let analysis: FusionAnalysis | undefined;
  try {
    const judgePlan = config.stagePlan.judge;
    judge = await runChild({
      id: `judge-${randomId()}`,
      stage: "judge",
      model: judgePlan.model,
      label: judgePlan.label,
      runner: judgePlan.runner,
      runnerModel: judgePlan.runnerModel,
      cwd: config.cwd,
      artifactsDir: config.artifactsDir,
      prompt: buildJudgePrompt(params.prompt, successfulPanel, config),
      systemPrompt: buildJudgeSystemPrompt(config),
      tools: toolsForRunner(config.judgeTools, judgePlan.runner, webAccess),
      timeoutMs: config.childTimeoutMs,
      thinking: config.thinking,
      signal: ctx.signal,
      childExtensions: config.childExtensions,
      projectTrusted: ctx.projectTrusted,
      onProgress(summary) {
        emit({ judge: summary, failed_models: failedModels });
      },
    }, config);
    const parsed = parseJsonObject(judge.output);
    analysis = normalizeAnalysis(parsed);
    if (!analysis) {
      judge = { ...judge, status: "error", errorMessage: "judge output was not valid Fusion analysis JSON" };
    } else {
      await writeTextFile(join(config.artifactsDir, "analysis.json"), JSON.stringify(analysis, null, 2));
    }
  } catch (error) {
    judge = stageErrorSummary("judge", config.stagePlan.judge, error);
  }

  emit({ judge, analysis, failed_models: failedModels });

  let synthesis: ChildRunSummary;
  let finalAnswer: string;
  try {
    const synthesisPlan = config.stagePlan.synthesis;
    synthesis = await runChild({
      id: `synthesis-${randomId()}`,
      stage: "synthesis",
      model: synthesisPlan.model,
      label: synthesisPlan.label,
      runner: synthesisPlan.runner,
      runnerModel: synthesisPlan.runnerModel,
      cwd: config.cwd,
      artifactsDir: config.artifactsDir,
      prompt: buildSynthesisPrompt(params.prompt, successfulPanel, analysis, config),
      systemPrompt: buildSynthesisSystemPrompt(config),
      tools: toolsForRunner(config.synthesisTools, synthesisPlan.runner, webAccess),
      timeoutMs: config.childTimeoutMs,
      thinking: config.thinking,
      signal: ctx.signal,
      childExtensions: config.childExtensions,
      projectTrusted: ctx.projectTrusted,
      onProgress(summary) {
        emit({ judge, analysis, synthesis: summary, failed_models: failedModels });
      },
    }, config);
    finalAnswer = synthesis.status === "ok" && synthesis.output.trim()
      ? synthesis.output.trim()
      : fallbackAnswer(params.prompt, successfulPanel, analysis);
  } catch (error) {
    synthesis = stageErrorSummary("synthesis", config.stagePlan.synthesis, error);
    finalAnswer = fallbackAnswer(params.prompt, successfulPanel, analysis);
  }

  await writeTextFile(join(config.artifactsDir, "final.md"), finalAnswer);

  const status = finalRunStatus({ failedModels, judge, synthesis });
  const details = makeDetails(params.prompt, config, panel, {
    status: status.status,
    webAccess,
    failed_models: failedModels.length > 0 ? failedModels : undefined,
    judge,
    analysis,
    synthesis,
    failure_reason: status.failure_reason,
    finalAnswer: params.includeRawResponses ? finalAnswer : truncateText(finalAnswer, config.maxStoredResponseChars),
  });

  ctx.onUpdate?.(details, `Fusion complete: ${successfulPanel.length}/${panel.length} panel models succeeded.`);
  return { finalAnswer, details };
}

export const __test__ = {
  parseJsonObject,
  normalizeAnalysis,
  truncateText,
};
