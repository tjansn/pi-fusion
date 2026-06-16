import { randomUUID } from "node:crypto";
import {
  asText,
  assignLatestUsage,
  mergeStreamingText,
  usagePatchHasStats,
  type ChildRunnerAdapter,
} from "./harness.ts";
import { claudeEffort, thinkingFromModel } from "../model-routing.ts";
import type { UsageStats } from "../types.ts";

function claudeToolsFromPiTools(tools: string[]): string[] {
  const mapped = tools
    .map((tool) => {
      switch (tool) {
        case "read":
          return "Read";
        case "write":
          return "Write";
        case "edit":
          return "Edit";
        case "bash":
          return "Bash";
        case "grep":
          return "Grep";
        case "find":
          return "Glob";
        case "ls":
          return "LS";
        case "web_search":
        case "websearch":
          return "WebSearch";
        case "web_fetch":
        case "fetch_content":
        case "get_search_content":
          return "WebFetch";
        case "code_search":
          return "Grep";
        default:
          return /^[A-Z][A-Za-z0-9_:-]*$/.test(tool) ? tool : undefined;
      }
    })
    .filter((tool): tool is string => Boolean(tool));
  return Array.from(new Set(mapped));
}

function usageFromClaudeEvent(event: any): Partial<UsageStats> {
  const usage = event?.usage ?? event?.message?.usage ?? event?.event?.usage ?? event?.event?.message?.usage;
  const parsed: Partial<UsageStats> = usage
    ? {
        input: usage.input ?? usage.input_tokens ?? 0,
        output: usage.output ?? usage.output_tokens ?? 0,
        cacheRead: usage.cacheRead ?? usage.cache_read ?? usage.cache_read_input_tokens ?? 0,
        cacheWrite:
          usage.cacheWrite ??
          usage.cache_write ??
          usage.cache_creation_input_tokens ??
          usage.cache_creation ??
          0,
        cost: usage.cost?.total ?? usage.cost ?? 0,
        contextTokens: usage.totalTokens ?? usage.total_tokens ?? 0,
        turns: event?.num_turns ?? event?.numTurns ?? 0,
      }
    : {};

  const totalCost = event?.total_cost_usd ?? event?.totalCostUsd ?? event?.cost_usd;
  if (typeof totalCost === "number") parsed.cost = totalCost;
  const turns = event?.num_turns ?? event?.numTurns;
  if (typeof turns === "number") parsed.turns = turns;
  return parsed;
}

function extractClaudeTextEvent(event: any): { text: string; mode: "snapshot" | "delta" } | undefined {
  if (event?.type === "assistant" && event.message) {
    const text = asText(event.message.content);
    if (text) return { text, mode: "snapshot" };
  }

  const deltaText =
    event?.delta?.text ??
    event?.message?.delta?.text ??
    event?.content_block_delta?.delta?.text ??
    event?.text_delta ??
    event?.delta;
  if (typeof deltaText === "string" && deltaText) return { text: deltaText, mode: "delta" };

  return undefined;
}

interface ClaudeState {
  resultText: string;
  cliError?: string;
  sessionId: string;
}

export const claudeChildAdapter: ChildRunnerAdapter<ClaudeState> = {
  runner: "claude",
  build({ request, config, paths, summary, usage, emit }) {
    const sessionId = randomUUID();
    const args: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--append-system-prompt-file",
      paths.systemFile,
      "--model",
      request.runnerModel,
      "--session-id",
      sessionId,
    ];

    const effort = claudeEffort(request.thinking ?? thinkingFromModel(request.model));
    if (effort) args.push("--effort", effort);
    if (config.claudePermissionMode) args.push("--permission-mode", config.claudePermissionMode);

    const claudeTools = claudeToolsFromPiTools(request.tools);
    args.push("--tools", claudeTools.length > 0 ? claudeTools.join(",") : "");

    const state: ClaudeState = { resultText: "", sessionId };

    return {
      command: config.claudeCommand,
      args,
      stdin: request.prompt,
      stdinMode: "pipe",
      sessionFile: `claude:${sessionId}`,
      metadata: [`- claude_session_id: ${sessionId}`],
      state,
      emptyOutputMessage: "claude child produced no assistant output",
      onLine(line) {
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }

        const actualModel = event?.model ?? event?.message?.model ?? event?.event?.message?.model;
        if (typeof actualModel === "string" && actualModel.trim() && summary.runnerModel !== actualModel.trim()) {
          summary.runnerModel = actualModel.trim();
          emit();
        }

        const usagePatch = usageFromClaudeEvent(event);
        assignLatestUsage(usage, usagePatch);
        if (usagePatchHasStats(usagePatch)) emit();

        const textEvent = extractClaudeTextEvent(event);
        if (textEvent) {
          summary.output = mergeStreamingText(summary.output, textEvent.text, textEvent.mode).trimStart();
          usage.turns = Math.max(usage.turns, summary.output ? 1 : 0);
          emit();
        }

        if (event.type === "result") {
          if (typeof event.result === "string" && event.result.trim()) {
            state.resultText = event.result.trim();
            summary.output = state.resultText;
          }
          if (event.is_error || event.subtype === "error") {
            state.cliError = event.error ?? event.message ?? event.result ?? "claude result reported an error";
          }
          if (summary.output) usage.turns = Math.max(usage.turns, 1);
          emit();
        } else if (event.type === "error") {
          state.cliError = event.error ?? event.message ?? JSON.stringify(event);
        }
      },
      finalize() {
        return { output: (state.resultText || summary.output).trim(), errorMessage: state.cliError };
      },
    };
  },
};
