import type { ChildRunRequest } from "./harness.ts";
import { runSpawnedChild } from "./harness.ts";
import { claudeChildAdapter } from "./claude.ts";
import { codexChildAdapter } from "./codex.ts";
import { ollamaChildAdapter } from "./ollama.ts";
import { piChildAdapter } from "./pi.ts";
import type { ChildRunSummary, EffectiveFusionConfig } from "../types.ts";

export async function runChild(request: ChildRunRequest, config: EffectiveFusionConfig): Promise<ChildRunSummary> {
  switch (request.runner) {
    case "claude":
      return runSpawnedChild(request, config, claudeChildAdapter);
    case "codex":
      return runSpawnedChild(request, config, codexChildAdapter);
    case "ollama":
      return runSpawnedChild(request, config, ollamaChildAdapter);
    case "pi":
    default:
      return runSpawnedChild(request, config, piChildAdapter);
  }
}

export type { ChildRunRequest } from "./harness.ts";
