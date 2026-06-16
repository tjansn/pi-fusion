import { getMarkdownTheme, keyHint } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { THINKING_SUFFIX_RE } from "./constants.ts";
import { truncateText } from "./text.ts";
import type { ChildRunSummary, FusionRunDetails, FusionStagePlan, FusionWebAccessStatus, UsageStats } from "./types.ts";

function formatTokens(count: number): string {
  if (!count) return "0";
  if (count < 1000) return String(count);
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

function usageHasStats(usage: UsageStats | undefined): boolean {
  if (!usage) return false;
  return Boolean(usage.turns || usage.input || usage.output || usage.cacheRead || usage.cacheWrite || usage.cost || usage.contextTokens);
}

function formatUsage(usage: UsageStats | undefined, options: { showEmpty?: boolean; placeholder?: boolean } = {}): string {
  if (!usage || !usageHasStats(usage)) return options.placeholder ? "↑? ↓?" : options.showEmpty ? "usage n/a" : "";
  const parts: string[] = [];
  if (usage.turns) parts.push(`${usage.turns} turns`);
  if (usage.input) parts.push(`↑${formatTokens(usage.input)}`);
  if (usage.output) parts.push(`↓${formatTokens(usage.output)}`);
  if (usage.cacheRead) parts.push(`R${formatTokens(usage.cacheRead)}`);
  if (usage.cacheWrite) parts.push(`W${formatTokens(usage.cacheWrite)}`);
  if (usage.cost) parts.push(`$${usage.cost.toFixed(4)}`);
  else if (options.showEmpty && (usage.input || usage.output || usage.turns)) parts.push("$n/a");
  if (usage.contextTokens) parts.push(`ctx:${formatTokens(usage.contextTokens)}`);
  return parts.join(" ");
}

function formatElapsed(ms: number | undefined): string {
  if (!Number.isFinite(ms) || !ms) return "00:00:00";
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function thinkingSuffix(model: string): string {
  return model.match(THINKING_SUFFIX_RE)?.[0] ?? "";
}

function runnerLabel(runner: string | undefined): string {
  if (runner === "claude") return "claude code";
  if (runner === "codex") return "codex";
  if (runner === "ollama") return "ollama";
  if (runner === "pi") return "pi";
  return runner ?? "unknown";
}

function stripProviderAndThinking(model: string): string {
  return model
    .replace(THINKING_SUFFIX_RE, "")
    .replace(/^anthropic\//i, "")
    .replace(/^claude\//i, "")
    .replace(/^codex\//i, "")
    .replace(/^openai-pro\//i, "")
    .replace(/^ollama\//i, "");
}

function compactClaudeModelName(model: string): string {
  const raw = stripProviderAndThinking(model).toLowerCase();
  const alias: Record<string, string> = {
    opus: "opus4.8",
    sonnet: "sonnet5.4",
    haiku: "haiku4.5",
    fable: "fable5",
  };
  if (alias[raw]) return alias[raw];

  const withoutPrefix = raw.replace(/^claude-/, "");
  const match = withoutPrefix.match(/^(opus|sonnet|haiku|fable)-(\d+)-(\d+)(?:-\d{8})?$/);
  if (match) return `${match[1]}${match[2]}.${match[3]}`;
  return withoutPrefix;
}

function compactModelName(runner: string | undefined, model: string): string {
  if (runner === "claude") return compactClaudeModelName(model);
  return stripProviderAndThinking(model);
}

function stageModelDisplay(stage: { runner?: string; runnerModel?: string; model: string }): string {
  const suffix = thinkingSuffix(stage.model);
  const actualOrRunnerModel = stage.runnerModel || stage.model;
  const displayModel = compactModelName(stage.runner, actualOrRunnerModel);
  return suffix && !displayModel.endsWith(suffix) ? `${displayModel}${suffix}` : displayModel;
}

function stageHarnessDisplay(stage: { runner?: string }): string {
  return `via ${runnerLabel(stage.runner)}`;
}

function statusIcon(status: ChildRunSummary["status"] | "pending"): string {
  if (status === "ok") return "✓";
  if (status === "error") return "✗";
  if (status === "pending") return "·";
  return "⏳";
}

export function firstText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const first = result.content?.[0];
  return first?.type === "text" && typeof first.text === "string" ? first.text : "";
}

export function finalAnswerFromMessage(message: { content?: unknown; details?: unknown }): string {
  const details = message.details as FusionRunDetails | undefined;
  if (details?.finalAnswer) return details.finalAnswer;
  return typeof message.content === "string" ? message.content : "";
}

export function firstPromptLine(prompt: string, max = 180): string {
  return prompt.split("\n").find((line) => line.trim())?.trim().slice(0, max) ?? "";
}

export function webStatusLine(webAccess: FusionWebAccessStatus | undefined): string | undefined {
  if (!webAccess) return "web(pi): unchecked";
  if (!webAccess.requested) return "web(pi): not requested by this Fusion config";
  if (webAccess.availableToolNames.length > 0) {
    const active = webAccess.activeToolNames.length ? `; parent active: ${webAccess.activeToolNames.join(", ")}` : "; parent active: none";
    const forwarded = webAccess.forwardedExtensions.length ? `; forwarded: ${webAccess.forwardedExtensions.length} temp extension(s)` : "";
    return `web(pi): available to child pi agents: ${webAccess.availableToolNames.join(", ")}${active}${forwarded}`;
  }
  if (webAccess.piChildNeedsWebAccess === false) {
    return "web(pi): not installed/detected, but no pi child in this run needs pi web tools";
  }
  return `web(pi): unavailable — install pi-web-access for pi child web_search/fetch_content/code_search`;
}

function fusionTitle(details: FusionRunDetails | undefined, prompt?: string, options: { includePrompt?: boolean } = {}): string {
  const preset = details?.config?.presetName ? ` '${details.config.presetName}'` : "";
  const modelCount = details?.panel.length ? ` ${details.panel.length} model${details.panel.length === 1 ? "" : "s"}` : "";
  const question = prompt ?? details?.prompt ?? "";
  return `pi:fusion${preset}${modelCount}${options.includePrompt && question ? ` — ${firstPromptLine(question, 120)}` : ""}`;
}

export function compactRunStatus(details: FusionRunDetails): string {
  const ok = details.panel.filter((p) => p.status === "ok").length;
  const failed = details.panel.filter((p) => p.status === "error").length;
  const done = details.panel.filter((p) => p.status === "ok" || p.status === "error").length;
  const panelText = `${ok}/${details.panel.length} panel ok${failed ? `, ${failed} failed` : ""}`;
  const usage = formatUsage(details.usage);
  const elapsed = details.elapsedMs ? `time elapsed: ${formatElapsed(details.elapsedMs)}` : "";
  const icon = details.status === "running" || done < details.panel.length ? "⏳" : details.status === "error" ? "✗" : details.status === "partial" ? "!" : "✓";
  return [icon, "pi:fusion", panelText, usage ? `— ${usage}` : "", elapsed].filter(Boolean).join(" ");
}

function stageLine(summary: ChildRunSummary, label?: string): string {
  const usage = formatUsage(summary.usage, {
    showEmpty: summary.status === "ok" || summary.status === "error",
    placeholder: summary.status === "running",
  });
  const elapsed = summary.elapsedMs ?? (summary.status === "running" ? Date.now() - summary.startedAt : undefined);
  const elapsedText = elapsed !== undefined ? `time elapsed: ${formatElapsed(elapsed)}` : "";
  const statusText = summary.status;
  const error = summary.status === "error" && summary.errorMessage ? ` — ${summary.errorMessage}` : "";
  const prefix = label ? `${label}:` : statusIcon(summary.status);
  return [prefix, stageModelDisplay(summary), stageHarnessDisplay(summary), statusText, usage, elapsedText, error].filter(Boolean).join(" ");
}

function plannedStageLine(plan: FusionStagePlan, label: string): string {
  return [`${label}:`, stageModelDisplay(plan), stageHarnessDisplay(plan), "pending"].filter(Boolean).join(" ");
}

export function fusionProgressLines(
  details: FusionRunDetails,
  options: { includePrompt?: boolean; includeDraft?: boolean; maxDraftChars?: number; includeArtifacts?: boolean } = {},
): string[] {
  const lines: string[] = [fusionTitle(details, undefined, { includePrompt: !options.includePrompt })];
  if (options.includePrompt && details.prompt) lines.push(firstPromptLine(details.prompt, 260));
  lines.push(compactRunStatus(details));
  const webLine = webStatusLine(details.webAccess);
  if (webLine) lines.push(webLine);

  for (const panel of details.panel) lines.push(stageLine(panel));

  if (details.judge) lines.push(stageLine(details.judge, "judge"));
  else if (details.config?.stagePlan?.judge) lines.push(plannedStageLine(details.config.stagePlan.judge, "judge"));

  if (details.synthesis) lines.push(stageLine(details.synthesis, "synthesis"));
  else if (details.config?.stagePlan?.synthesis) lines.push(plannedStageLine(details.config.stagePlan.synthesis, "synthesis"));

  if (details.config?.modelPlan?.warnings.length) {
    for (const warning of details.config.modelPlan.warnings) lines.push(`warning: ${warning}`);
  }
  if (details.webAccess?.suggestion) lines.push(details.webAccess.suggestion);
  if (options.includeArtifacts && details.artifactsDir) lines.push(`artifacts: ${details.artifactsDir}`);

  const draft = details.synthesis?.output?.trim();
  if (options.includeDraft && draft) {
    lines.push("", "synthesis draft:", truncateText(draft, options.maxDraftChars ?? 1800));
  }
  return lines;
}

export function renderFusionDetails(
  details: FusionRunDetails | undefined,
  fallbackText: string,
  options: { expanded?: boolean; isPartial?: boolean },
  theme: any,
) {
  if (!details) return new Text(fallbackText, 0, 0);

  const isRunning = options.isPartial || details.status === "running" || details.panel.some((p) => p.status === "running" || p.status === "pending");
  const answer = details.finalAnswer || fallbackText;
  const progress = fusionProgressLines(details, {
    includePrompt: true,
    includeDraft: isRunning,
    maxDraftChars: 1800,
    includeArtifacts: Boolean(options.expanded),
  });

  if (isRunning) {
    return new Text(progress.join("\n"), 0, 0);
  }

  if (options.expanded) {
    const container = new Container();
    container.addChild(new Text(progress.join("\n"), 0, 0));
    if (details.config?.modelPlan) {
      const plan = details.config.modelPlan;
      container.addChild(new Text(`model plan: ${plan.source}, ${plan.panelSize} panel model(s): ${plan.panelModels.join(", ")}; judge=${plan.judgeModel}; synthesis=${plan.synthesizerModel}`, 0, 0));
    }
    container.addChild(new Spacer(1));
    container.addChild(new Markdown(answer || "(no answer)", 0, 0, getMarkdownTheme()));

    if (details.analysis) {
      const analysisLines: string[] = [];
      if (details.analysis.consensus.length) analysisLines.push(`Consensus: ${details.analysis.consensus.length}`);
      if (details.analysis.contradictions.length) analysisLines.push(`Contradictions: ${details.analysis.contradictions.length}`);
      if (details.analysis.unique_insights.length) analysisLines.push(`Unique insights: ${details.analysis.unique_insights.length}`);
      if (details.analysis.blind_spots.length) analysisLines.push(`Blind spots: ${details.analysis.blind_spots.length}`);
      if (analysisLines.length) {
        container.addChild(new Spacer(1));
        container.addChild(new Text(theme.fg("muted", analysisLines.join(" · ")), 0, 0));
      }
    }
    return container;
  }

  const preview = truncateText(answer || "(no answer)", 1800)
    .split("\n")
    .slice(0, 10)
    .join("\n");
  return new Text(`${progress.join("\n")}\n\n${theme.fg("toolOutput", preview)}\n${theme.fg("muted", keyHint("app.tools.expand", "to expand"))}`, 0, 0);
}
