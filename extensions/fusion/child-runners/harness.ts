import { spawn } from "node:child_process";
import { join } from "node:path";
import { safeName, writeTextFile } from "../artifacts.ts";
import type { ChildRunner, ChildRunSummary, EffectiveFusionConfig, FusionStage, UsageStats } from "../types.ts";
import { addUsage, emptyUsage } from "../types.ts";

export type AnyMessage = {
  role?: string;
  content?: unknown;
  usage?: any;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
};

export interface ChildRunRequest {
  id: string;
  stage: FusionStage;
  model: string;
  label: string;
  runner: ChildRunner;
  runnerModel: string;
  cwd: string;
  artifactsDir: string;
  prompt: string;
  systemPrompt: string;
  tools: string[];
  timeoutMs: number;
  thinking?: string;
  signal?: AbortSignal;
  childExtensions?: string[];
  projectTrusted?: boolean;
  onProgress?: (summary: ChildRunSummary) => void;
}

export interface ChildRunPaths {
  promptFile: string;
  systemFile: string;
  outputFile: string;
  sessionFile: string;
}

export interface ChildRuntimeContext<TState extends object = Record<string, never>> {
  request: ChildRunRequest;
  config: EffectiveFusionConfig;
  paths: ChildRunPaths;
  summary: ChildRunSummary;
  usage: UsageStats;
  state: TState;
  emit: () => void;
}

export interface ChildFinalizeContext<TState extends object = Record<string, never>> extends ChildRuntimeContext<TState> {
  exitCode: number;
  stderr: string;
}

export interface ChildRuntime<TState extends object = Record<string, never>> {
  command: string;
  args: string[];
  stdin?: string;
  stdinMode?: "ignore" | "pipe";
  env?: NodeJS.ProcessEnv;
  sessionFile?: string;
  metadata?: Array<string | undefined>;
  state: TState;
  onLine?: (line: string, ctx: ChildRuntimeContext<TState>) => void;
  onStdoutChunk?: (chunk: string, ctx: ChildRuntimeContext<TState>) => void;
  finalize?: (ctx: ChildFinalizeContext<TState>) => Promise<ChildFinalizeResult> | ChildFinalizeResult;
  emptyOutputMessage?: string;
}

export interface ChildFinalizeResult {
  output?: string;
  errorMessage?: string;
  sessionFile?: string;
  metadata?: Array<string | undefined>;
}

export interface ChildRunnerAdapter<TState extends object = Record<string, never>> {
  runner: ChildRunner;
  build(ctx: Omit<ChildRuntimeContext<TState>, "state">): Promise<ChildRuntime<TState>> | ChildRuntime<TState>;
}

export function asText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part && typeof part === "object" && (part as any).type === "text") {
        return typeof (part as any).text === "string" ? (part as any).text : "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export function getFinalAssistantText(messages: AnyMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== "assistant") continue;
    const text = asText(msg.content).trim();
    if (text) return text;
    if (msg.stopReason === "error" && msg.errorMessage) return `Error: ${msg.errorMessage}`;
  }
  return "";
}

function usageFromMessage(msg: AnyMessage): Partial<UsageStats> {
  const usage = msg.usage;
  if (!usage) return {};
  return {
    input: usage.input ?? usage.input_tokens ?? 0,
    output: usage.output ?? usage.output_tokens ?? 0,
    cacheRead: usage.cacheRead ?? usage.cache_read ?? usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cacheWrite ?? usage.cache_write ?? usage.cache_creation_input_tokens ?? 0,
    cost: usage.cost?.total ?? usage.cost ?? 0,
    contextTokens: usage.totalTokens ?? usage.total_tokens ?? 0,
    turns: 0,
  };
}

export function summarizeUsage(messages: AnyMessage[]): UsageStats {
  const usage = emptyUsage();
  for (const msg of messages) {
    if (msg.role !== "assistant") continue;
    usage.turns += 1;
    addUsage(usage, usageFromMessage(msg));
  }
  return usage;
}

export function assignLatestUsage(target: UsageStats, source: Partial<UsageStats> | undefined): void {
  if (!source) return;
  target.input = Math.max(target.input, source.input ?? 0);
  target.output = Math.max(target.output, source.output ?? 0);
  target.cacheRead = Math.max(target.cacheRead, source.cacheRead ?? 0);
  target.cacheWrite = Math.max(target.cacheWrite, source.cacheWrite ?? 0);
  target.cost = Math.max(target.cost, source.cost ?? 0);
  target.contextTokens = Math.max(target.contextTokens, source.contextTokens ?? 0);
  target.turns = Math.max(target.turns, source.turns ?? 0);
}

export function usagePatchHasStats(usage: Partial<UsageStats> | undefined): boolean {
  return Boolean(usage?.turns || usage?.input || usage?.output || usage?.cacheRead || usage?.cacheWrite || usage?.cost || usage?.contextTokens);
}

function startProgressHeartbeat(
  summary: ChildRunSummary,
  usage: UsageStats,
  onProgress: ((summary: ChildRunSummary) => void) | undefined,
  intervalMs = 1000,
): () => void {
  if (!onProgress) return () => undefined;
  const timer = setInterval(() => {
    if (summary.status !== "running") return;
    summary.elapsedMs = Date.now() - summary.startedAt;
    onProgress({ ...summary, usage: { ...usage } });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export function mergeStreamingText(previous: string, next: string, mode: "snapshot" | "delta" = "snapshot"): string {
  if (!next) return previous;
  if (!previous || mode === "snapshot") {
    if (next.length >= previous.length && next.startsWith(previous)) return next;
    if (previous && !previous.endsWith(next)) return `${previous}${next}`;
    return next;
  }
  return `${previous}${next}`;
}

function finalizeErrorMessage(options: {
  spawnError?: string;
  timedOut: boolean;
  timeoutMs: number;
  adapterError?: string;
  exitCode: number;
  stderr: string;
  output: string;
  runner: ChildRunner;
  emptyOutputMessage?: string;
}): string | undefined {
  if (options.spawnError) return options.spawnError;
  if (options.timedOut) return `Timed out after ${Math.round(options.timeoutMs / 1000)}s`;
  if (options.adapterError) return options.adapterError;
  if (options.exitCode !== 0) return options.stderr.trim() || `${options.runner} exited with code ${options.exitCode}`;
  if (!options.output) return options.emptyOutputMessage ?? `${options.runner} child produced no assistant output`;
  return undefined;
}

function buildOutputMarkdown(request: ChildRunRequest, finalSummary: ChildRunSummary, metadata: Array<string | undefined>): string {
  return [
    `# ${request.stage}: ${request.label}`,
    "",
    `- model: ${request.model}`,
    `- runner: ${finalSummary.runner}`,
    `- runner_model: ${finalSummary.runnerModel}`,
    ...metadata,
    `- status: ${finalSummary.status}`,
    `- elapsed_ms: ${finalSummary.elapsedMs}`,
    finalSummary.errorMessage ? `- error: ${finalSummary.errorMessage}` : undefined,
    "",
    "## Output",
    "",
    finalSummary.output || "(no output)",
    finalSummary.stderr ? `\n\n## stderr\n\n\`\`\`\n${finalSummary.stderr}\n\`\`\`` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function runSpawnedChild<TState extends object>(
  request: ChildRunRequest,
  config: EffectiveFusionConfig,
  adapter: ChildRunnerAdapter<TState>,
): Promise<ChildRunSummary> {
  const startedAt = Date.now();
  const usage = emptyUsage();
  const summary: ChildRunSummary = {
    id: request.id,
    stage: request.stage,
    model: request.model,
    label: request.label,
    runner: adapter.runner,
    runnerModel: request.runnerModel,
    status: "running",
    startedAt,
    output: "",
    usage,
  };
  const emit = () => request.onProgress?.({ ...summary, usage: { ...usage } });
  request.onProgress?.(summary);
  const stopHeartbeat = startProgressHeartbeat(summary, usage, request.onProgress);

  const paths: ChildRunPaths = {
    promptFile: join(request.artifactsDir, "prompts", `${request.id}-${request.stage}.md`),
    systemFile: join(request.artifactsDir, "prompts", `${request.id}-${request.stage}-system.md`),
    outputFile: join(request.artifactsDir, "outputs", `${request.id}-${safeName(request.label)}.md`),
    sessionFile: join(request.artifactsDir, "sessions", `${request.id}-${safeName(request.label)}.jsonl`),
  };
  await writeTextFile(paths.promptFile, request.prompt);
  await writeTextFile(paths.systemFile, request.systemPrompt);

  const runtime = await adapter.build({ request, config, paths, summary, usage, emit });
  const runtimeContext: ChildRuntimeContext<TState> = { request, config, paths, summary, usage, state: runtime.state, emit };

  let stderr = "";
  let stdoutRemainder = "";
  let timedOut = false;
  let spawnError: string | undefined;

  const exitCode = await new Promise<number>((resolveExit) => {
    const child = spawn(runtime.command, runtime.args, {
      cwd: request.cwd,
      shell: false,
      stdio: [runtime.stdinMode === "ignore" && runtime.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PI_FUSION_DEPTH: String(Number(process.env.PI_FUSION_DEPTH ?? "0") + 1),
        PI_FUSION_CHILD_ID: request.id,
        ...runtime.env,
      },
    });

    const kill = (signalName: NodeJS.Signals) => {
      try {
        child.kill(signalName);
      } catch {
        // ignore
      }
    };
    const hardKillSoon = () => setTimeout(() => kill("SIGKILL"), 5000).unref?.();

    const timeout = setTimeout(() => {
      timedOut = true;
      kill("SIGTERM");
      hardKillSoon();
    }, request.timeoutMs);
    timeout.unref?.();

    const abort = () => {
      kill("SIGTERM");
      hardKillSoon();
    };
    if (request.signal?.aborted) abort();
    else request.signal?.addEventListener("abort", abort, { once: true });

    const processLine = (line: string) => {
      if (!line.trim()) return;
      runtime.onLine?.(line, runtimeContext);
    };

    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      if (runtime.onStdoutChunk) {
        runtime.onStdoutChunk(text, runtimeContext);
        return;
      }
      stdoutRemainder += text;
      const lines = stdoutRemainder.split("\n");
      stdoutRemainder = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    });

    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      spawnError = error.message;
    });

    child.on("close", (code) => {
      clearTimeout(timeout);
      request.signal?.removeEventListener("abort", abort);
      if (!runtime.onStdoutChunk && stdoutRemainder.trim()) processLine(stdoutRemainder);
      resolveExit(code ?? (spawnError ? 1 : 0));
    });

    if (runtime.stdinMode !== "ignore") {
      child.stdin?.on("error", () => {
        // Child may exit before stdin closes on auth/config errors.
      });
      child.stdin?.end(runtime.stdin ?? "");
    }
  });

  stopHeartbeat();
  const endedAt = Date.now();
  const finalize = await runtime.finalize?.({ ...runtimeContext, exitCode, stderr });
  const output = (finalize?.output ?? summary.output).trim();
  const errorMessage = finalizeErrorMessage({
    spawnError,
    timedOut,
    timeoutMs: request.timeoutMs,
    adapterError: finalize?.errorMessage,
    exitCode,
    stderr,
    output,
    runner: adapter.runner,
    emptyOutputMessage: runtime.emptyOutputMessage,
  });

  const finalSummary: ChildRunSummary = {
    ...summary,
    status: errorMessage ? "error" : "ok",
    endedAt,
    elapsedMs: endedAt - startedAt,
    exitCode,
    output,
    outputFile: paths.outputFile,
    stderr: stderr.trim() || undefined,
    errorMessage,
    sessionFile: finalize?.sessionFile ?? runtime.sessionFile,
    usage,
  };

  await writeTextFile(paths.outputFile, buildOutputMarkdown(request, finalSummary, [...(runtime.metadata ?? []), ...(finalize?.metadata ?? [])]));

  request.onProgress?.(finalSummary);
  return finalSummary;
}
