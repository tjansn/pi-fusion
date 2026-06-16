import { type ChildRunnerAdapter } from "./harness.ts";

interface OllamaState {}

export const ollamaChildAdapter: ChildRunnerAdapter<OllamaState> = {
  runner: "ollama",
  build({ request, config, summary, usage, emit }) {
    return {
      command: config.ollamaCommand,
      args: ["run", request.runnerModel],
      stdin: `${request.systemPrompt}\n\n${request.prompt}`,
      stdinMode: "pipe",
      state: {},
      emptyOutputMessage: "ollama child produced no assistant output",
      onStdoutChunk(chunk) {
        summary.output += chunk;
        usage.turns = Math.max(usage.turns, 1);
        emit();
      },
      finalize() {
        return { output: summary.output.trim() };
      },
    };
  },
};
