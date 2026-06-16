import { existsSync } from "node:fs";
import { basename } from "node:path";
import { getFinalAssistantText, asText, summarizeUsage, type AnyMessage, type ChildRunnerAdapter } from "./harness.ts";
import { withThinking } from "../model-routing.ts";

function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const currentScript = process.argv[1];
  const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
  if (currentScript && !isBunVirtualScript && existsSync(currentScript)) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }

  const execName = basename(process.execPath).toLowerCase();
  const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
  if (!isGenericRuntime) {
    return { command: process.execPath, args };
  }

  return { command: "pi", args };
}

interface PiState {
  messages: AnyMessage[];
}

export const piChildAdapter: ChildRunnerAdapter<PiState> = {
  runner: "pi",
  build({ request, paths, summary, usage, emit }) {
    const args: string[] = ["--mode", "json", "-p", "--session", paths.sessionFile];
    if (request.projectTrusted) args.push("--approve");
    args.push("--model", withThinking(request.runnerModel, request.thinking));

    if (request.tools.length > 0) args.push("--tools", request.tools.join(","));
    else args.push("--no-tools");

    args.push("--exclude-tools", "pi_fusion,fusion");
    for (const extensionPath of request.childExtensions ?? []) args.push("-e", extensionPath);
    args.push("--append-system-prompt", paths.systemFile);
    args.push(`@${paths.promptFile}`);

    const invocation = getPiInvocation(args);
    const state: PiState = { messages: [] };

    return {
      command: invocation.command,
      args: invocation.args,
      stdinMode: "ignore",
      env: { PI_SKIP_VERSION_CHECK: process.env.PI_SKIP_VERSION_CHECK ?? "1" },
      sessionFile: paths.sessionFile,
      state,
      emptyOutputMessage: "pi child produced no assistant output",
      onLine(line) {
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }

        if (event.type === "message_update" && event.message?.role === "assistant") {
          const text = asText(event.message.content).trim();
          if (text && text !== summary.output) {
            summary.output = text;
            emit();
          }
        }

        if (event.type === "message_end" && event.message) {
          const msg = event.message as AnyMessage;
          state.messages.push(msg);
          if (msg.role === "assistant") {
            Object.assign(usage, summarizeUsage(state.messages));
            summary.output = getFinalAssistantText(state.messages);
            summary.stopReason = msg.stopReason;
            summary.errorMessage = msg.errorMessage;
            emit();
          }
        }

        if ((event.type === "tool_execution_end" || event.type === "tool_result_end" || event.type === "tool_result") && event.message) {
          state.messages.push(event.message as AnyMessage);
        }
      },
      finalize() {
        Object.assign(usage, summarizeUsage(state.messages));
        const lastAssistant = [...state.messages].reverse().find((m) => m.role === "assistant");
        return {
          output: getFinalAssistantText(state.messages).trim(),
          errorMessage: lastAssistant?.stopReason === "error" ? lastAssistant.errorMessage || "assistant stopReason=error" : undefined,
        };
      },
    };
  },
};
