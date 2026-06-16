import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  assignLatestUsage,
  mergeStreamingText,
  usagePatchHasStats,
  type ChildRunnerAdapter,
} from "./harness.ts";
import { safeName } from "../artifacts.ts";
import { codexEffort, thinkingFromModel } from "../model-routing.ts";
import type { UsageStats } from "../types.ts";

function usageFromCodexEvent(event: any): Partial<UsageStats> {
  const usage =
    event?.usage ??
    event?.token_usage ??
    event?.usage_metadata ??
    event?.info?.total_token_usage ??
    event?.info?.last_token_usage ??
    event?.metrics?.usage;
  const parsed: Partial<UsageStats> = usage && typeof usage === "object"
    ? {
        input: usage.input ?? usage.input_tokens ?? usage.prompt_tokens ?? usage.total_input_tokens ?? 0,
        output:
          usage.output ??
          usage.output_tokens ??
          usage.completion_tokens ??
          usage.total_output_tokens ??
          usage.reasoning_output_tokens ??
          0,
        cacheRead: usage.cacheRead ?? usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? usage.cache_read ?? 0,
        cacheWrite: usage.cacheWrite ?? usage.cache_creation_input_tokens ?? usage.cache_write ?? 0,
        cost: usage.cost?.total ?? usage.cost ?? usage.cost_usd ?? event?.cost_usd ?? 0,
        contextTokens: usage.totalTokens ?? usage.total_tokens ?? usage.total ?? 0,
        turns: usage.turns ?? event?.turns ?? 0,
      }
    : {};
  if (event?.type === "turn.completed" || event?.type === "turn_completed") parsed.turns = Math.max(parsed.turns ?? 0, 1);
  return parsed;
}

interface CodexState {
  cliError?: string;
  codexLastFile: string;
}

export const codexChildAdapter: ChildRunnerAdapter<CodexState> = {
  runner: "codex",
  build({ request, config, paths, summary, usage, emit }) {
    const codexLastFile = join(request.artifactsDir, "outputs", `${request.id}-${safeName(request.label)}-codex-last.txt`);
    const combinedPrompt = [
      "System instructions:",
      request.systemPrompt,
      "",
      "User prompt:",
      request.prompt,
    ].join("\n");

    const args = [
      "exec",
      "--json",
      "--model",
      request.runnerModel,
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "--color",
      "never",
      "--output-last-message",
      codexLastFile,
    ];
    const effort = codexEffort(request.thinking ?? thinkingFromModel(request.model));
    if (effort) args.push("-c", `model_reasoning_effort=\"${effort}\"`);
    args.push("-");

    const state: CodexState = { codexLastFile };

    return {
      command: config.codexCommand,
      args,
      stdin: combinedPrompt,
      stdinMode: "pipe",
      state,
      emptyOutputMessage: "codex child produced no assistant output",
      onLine(line) {
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        const usagePatch = usageFromCodexEvent(event);
        assignLatestUsage(usage, usagePatch);
        if (usagePatchHasStats(usagePatch)) emit();
        if (typeof event.message === "string") {
          if (event.type === "error") state.cliError = event.message;
          else {
            summary.output = mergeStreamingText(summary.output, event.message, "delta").trimStart();
            usage.turns = Math.max(usage.turns, 1);
            emit();
          }
        }
        if (typeof event.delta === "string") {
          summary.output = mergeStreamingText(summary.output, event.delta, "delta").trimStart();
          usage.turns = Math.max(usage.turns, 1);
          emit();
        }
        if (typeof event.text === "string" && /message/i.test(event.type ?? "")) {
          summary.output = mergeStreamingText(summary.output, event.text, "delta").trimStart();
          usage.turns = Math.max(usage.turns, 1);
          emit();
        }
        const item = event.item ?? event.data?.item;
        if (item?.type === "agent_message" && typeof item.text === "string" && item.text.trim()) {
          summary.output = mergeStreamingText(summary.output, item.text, "snapshot").trimStart();
          usage.turns = Math.max(usage.turns, 1);
          emit();
        }
        if ((item?.type === "message" || item?.type === "assistant_message") && Array.isArray(item.content)) {
          const itemText = item.content
            .map((part: any) => part?.text ?? part?.content ?? "")
            .filter((part: string) => typeof part === "string" && part.trim())
            .join("\n");
          if (itemText) {
            summary.output = mergeStreamingText(summary.output, itemText, "snapshot").trimStart();
            usage.turns = Math.max(usage.turns, 1);
            emit();
          }
        }
        if (event.type === "turn.failed") state.cliError = event.error?.message ?? JSON.stringify(event.error ?? event);
      },
      async finalize() {
        let output = summary.output.trim();
        try {
          const last = (await readFile(codexLastFile, "utf8")).trim();
          if (last) output = last;
        } catch {
          // best effort
        }
        return { output, errorMessage: state.cliError };
      },
    };
  },
};
