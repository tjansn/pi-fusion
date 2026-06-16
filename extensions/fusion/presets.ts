import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { commandExists } from "./commands.ts";
import {
  CLAUDE_THINKING,
  CODEX_THINKING,
  NO_THINKING,
  PI_THINKING,
  THINKING_SUFFIX_RE,
  type ThinkingEffort,
} from "./constants.ts";
import { parseYamlDocument } from "./yaml.ts";
import type { ChildRunner } from "./types.ts";

export type { ThinkingEffort } from "./constants.ts";

export interface FusionModelSpec {
  model: string;
  thinking?: ThinkingEffort;
}

export interface FusionPreset {
  name: string;
  path: string;
  scope: "user" | "project";
  panelSize?: number;
  models: FusionModelSpec[];
  judgeModel?: FusionModelSpec;
  synthesizerModel?: FusionModelSpec;
}

export interface ReachableModel {
  slug: string;
  runner: ChildRunner;
  runnerModel: string;
  source: "pi" | "claude" | "codex" | "ollama";
  label: string;
  description: string;
  thinkingOptions: ThinkingEffort[];
}

export interface ReachabilityReport {
  models: ReachableModel[];
  bySlug: Map<string, ReachableModel>;
  diagnostics: string[];
  codexProModel?: string;
}

export interface PresetAvailability {
  preset: FusionPreset;
  available: boolean;
  missingModels: string[];
  reasons: string[];
}

function getUserAgentDir(): string {
  try {
    return getAgentDir();
  } catch {
    return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  }
}

export function presetDirs(cwd: string, includeProject: boolean): Array<{ scope: "user" | "project"; dir: string }> {
  const dirs: Array<{ scope: "user" | "project"; dir: string }> = [
    { scope: "user", dir: join(getUserAgentDir(), "fusion-presets") },
  ];
  if (includeProject) dirs.push({ scope: "project", dir: join(cwd, ".pi", "fusion-presets") });
  return dirs;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number.parseInt(value, 10);
  return undefined;
}

function normalizeThinking(value: unknown): ThinkingEffort | undefined {
  const normalized = asString(value)?.toLowerCase();
  if (
    normalized === "off" ||
    normalized === "minimal" ||
    normalized === "low" ||
    normalized === "medium" ||
    normalized === "high" ||
    normalized === "xhigh" ||
    normalized === "max"
  ) {
    return normalized;
  }
  return undefined;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function splitModelThinking(value: string): FusionModelSpec {
  const trimmed = unquote(value).trim();
  const match = trimmed.match(THINKING_SUFFIX_RE);
  if (!match) return { model: trimmed };
  return { model: trimmed.slice(0, -match[0].length), thinking: normalizeThinking(match[1]) };
}

export function modelSpecToSlug(spec: FusionModelSpec | undefined): string | undefined {
  if (!spec?.model) return undefined;
  return spec.thinking ? `${spec.model}:${spec.thinking}` : spec.model;
}

function modelSpecFromRaw(value: unknown): FusionModelSpec | undefined {
  const stringValue = asString(value);
  if (stringValue) return splitModelThinking(stringValue);

  const record = asRecord(value);
  if (!record) return undefined;
  const model = asString(record.model ?? record.slug ?? record.name);
  if (!model) return undefined;
  const split = splitModelThinking(model);
  return { model: split.model, thinking: normalizeThinking(record.thinking ?? record.effort) ?? split.thinking };
}

function modelSpecsFromRaw(value: unknown): FusionModelSpec[] {
  if (Array.isArray(value)) return value.map(modelSpecFromRaw).filter((spec): spec is FusionModelSpec => Boolean(spec?.model));
  const single = modelSpecFromRaw(value);
  return single ? [single] : [];
}

function thinkingMapFromRaw(value: unknown): Map<string, ThinkingEffort> {
  const map = new Map<string, ThinkingEffort>();
  const record = asRecord(value);
  if (!record) return map;
  for (const [model, effortRaw] of Object.entries(record)) {
    const effort = normalizeThinking(effortRaw);
    if (effort) map.set(model.trim(), effort);
  }
  return map;
}

function applyThinkingDefaults(preset: FusionPreset, thinkingByModel: Map<string, ThinkingEffort>): void {
  for (const model of preset.models) model.thinking ??= thinkingByModel.get(model.model);
  if (preset.judgeModel?.model) preset.judgeModel.thinking ??= thinkingByModel.get(preset.judgeModel.model);
  if (preset.synthesizerModel?.model) preset.synthesizerModel.thinking ??= thinkingByModel.get(preset.synthesizerModel.model);
}

export function parseFusionPresetYaml(name: string, path: string, scope: "user" | "project", content: string): FusionPreset {
  const raw = parseYamlDocument(content, path);
  const obj = asRecord(raw);
  if (!obj) throw new Error("preset YAML must be a mapping/object");

  const preset: FusionPreset = {
    name,
    path,
    scope,
    panelSize: asPositiveInt(obj.panelSize ?? obj.size),
    models: modelSpecsFromRaw(obj.models ?? obj.panelModels ?? obj.fusionModels),
    judgeModel: modelSpecFromRaw(obj.judgeModel),
    synthesizerModel: modelSpecFromRaw(obj.synthesizerModel ?? obj.synthesisModel),
  };
  applyThinkingDefaults(preset, thinkingMapFromRaw(obj.thinking));
  return preset;
}

export function serializeFusionPresetYaml(preset: FusionPreset): string {
  const lines: string[] = [];
  lines.push(`# pi-fusion preset: ${preset.name}`);
  if (preset.panelSize) lines.push(`panelSize: ${preset.panelSize}`);
  lines.push("models:");
  for (const model of preset.models) {
    lines.push(`  - model: ${model.model}`);
    if (model.thinking) lines.push(`    thinking: ${model.thinking}`);
  }
  if (preset.judgeModel?.model) {
    lines.push("judgeModel:");
    lines.push(`  model: ${preset.judgeModel.model}`);
    if (preset.judgeModel.thinking) lines.push(`  thinking: ${preset.judgeModel.thinking}`);
  }
  if (preset.synthesizerModel?.model) {
    lines.push("synthesizerModel:");
    lines.push(`  model: ${preset.synthesizerModel.model}`);
    if (preset.synthesizerModel.thinking) lines.push(`  thinking: ${preset.synthesizerModel.thinking}`);
  }
  return `${lines.join("\n")}\n`;
}

export function loadFusionPresets(cwd: string, includeProject: boolean): FusionPreset[] {
  const presets: FusionPreset[] = [];
  for (const { scope, dir } of presetDirs(cwd, includeProject)) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (!/\.ya?ml$/i.test(file)) continue;
      const path = join(dir, file);
      const name = basename(file).replace(/\.ya?ml$/i, "");
      try {
        presets.push(parseFusionPresetYaml(name, path, scope, readFileSync(path, "utf8")));
      } catch (error) {
        presets.push({
          name,
          path,
          scope,
          models: [],
          judgeModel: { model: `invalid:${error instanceof Error ? error.message : String(error)}` },
        });
      }
    }
  }
  return presets.sort((a, b) => a.name.localeCompare(b.name));
}

export function saveFusionPreset(cwd: string, preset: FusionPreset, scope: "user" | "project"): string {
  const dir = presetDirs(cwd, scope === "project").find((d) => d.scope === scope)!.dir;
  mkdirSync(dir, { recursive: true });
  const safeName = preset.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "preset";
  const path = join(dir, `${safeName}.yaml`);
  const toSave = { ...preset, name: safeName, path, scope };
  writeFileSync(path, serializeFusionPresetYaml(toSave), "utf8");
  return path;
}

function addReachable(map: Map<string, ReachableModel>, model: ReachableModel) {
  if (!map.has(model.slug)) map.set(model.slug, model);
}

function normalizeCodexProModel(stdout: string): string | undefined {
  const modelLine = stdout.match(/model\s+([^\s]+)\s+·\s+openai/i)?.[1];
  if (modelLine) return modelLine.trim();
  return process.env.PI_FUSION_CODEX_PRO_MODEL || process.env.CODEX_MODEL;
}

function discoverCodex(diagnostics: string[], command = process.env.PI_FUSION_CODEX_COMMAND || "codex"): { available: boolean; proModel?: string } {
  if (!commandExists(command)) {
    diagnostics.push("codex: not found");
    return { available: false };
  }
  const result = spawnSync(command, ["doctor"], { encoding: "utf8", timeout: 8000, maxBuffer: 250_000 });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const authOk = /auth\s+auth is configured/i.test(output) || /stored auth mode\s+chatgpt/i.test(output);
  const proModel = normalizeCodexProModel(output) ?? "gpt-5.5";
  if (!authOk) diagnostics.push("codex: installed, auth not confirmed by `codex doctor`");
  else diagnostics.push(`codex: ChatGPT/OpenAI auth available, pro model ${proModel}`);
  return { available: authOk, proModel };
}

function discoverOllama(diagnostics: string[], command = process.env.PI_FUSION_OLLAMA_COMMAND || "ollama"): string[] {
  if (!commandExists(command)) {
    diagnostics.push("ollama: not found");
    return [];
  }
  const result = spawnSync(command, ["list"], { encoding: "utf8", timeout: 4000, maxBuffer: 250_000 });
  if (result.status !== 0) {
    diagnostics.push("ollama: installed, `ollama list` failed");
    return [];
  }
  const models = (result.stdout ?? "")
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/)[0])
    .filter(Boolean);
  diagnostics.push(`ollama: ${models.length} local model(s)`);
  return models;
}

export function discoverReachableModels(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  commands: { claudeCommand?: string; codexCommand?: string; ollamaCommand?: string } = {},
): ReachabilityReport {
  const bySlug = new Map<string, ReachableModel>();
  const diagnostics: string[] = [];

  const availablePiModels = typeof (ctx.modelRegistry as any)?.getAvailable === "function" ? (ctx.modelRegistry as any).getAvailable() : [];
  for (const model of availablePiModels) {
    const slug = `${model.provider}/${model.id}`;
    addReachable(bySlug, {
      slug,
      runner: "pi",
      runnerModel: slug,
      source: "pi",
      label: slug,
      description: `pi model · ctx ${model.contextWindow ?? "?"} · max ${model.maxTokens ?? "?"}`,
      thinkingOptions: model.reasoning ? PI_THINKING : NO_THINKING,
    });
  }
  diagnostics.push(`pi: ${availablePiModels.length} available model(s)`);

  if (commandExists(commands.claudeCommand || process.env.PI_FUSION_CLAUDE_COMMAND || "claude")) {
    for (const alias of ["sonnet", "opus", "haiku", "fable"]) {
      addReachable(bySlug, {
        slug: `claude/${alias}`,
        runner: "claude",
        runnerModel: alias,
        source: "claude",
        label: `claude/${alias}`,
        description: "Claude Code alias",
        thinkingOptions: CLAUDE_THINKING,
      });
    }
    diagnostics.push("claude: Claude Code available");
  } else {
    diagnostics.push("claude: not found");
  }

  const codex = discoverCodex(diagnostics, commands.codexCommand || process.env.PI_FUSION_CODEX_COMMAND || "codex");
  if (codex.available) {
    const proModel = codex.proModel ?? "gpt-5.5";
    for (const slug of [`codex/${proModel}`, "codex/pro-latest", "openai-pro/latest"]) {
      addReachable(bySlug, {
        slug,
        runner: "codex",
        runnerModel: slug.endsWith("latest") ? proModel : slug.replace(/^codex\//, ""),
        source: "codex",
        label: slug,
        description: `Codex CLI via ChatGPT/OpenAI subscription · ${proModel}`,
        thinkingOptions: CODEX_THINKING,
      });
    }
  }

  for (const name of discoverOllama(diagnostics, commands.ollamaCommand || process.env.PI_FUSION_OLLAMA_COMMAND || "ollama")) {
    addReachable(bySlug, {
      slug: `ollama/${name}`,
      runner: "ollama",
      runnerModel: name,
      source: "ollama",
      label: `ollama/${name}`,
      description: "local Ollama model",
      thinkingOptions: NO_THINKING,
    });
  }

  if (commandExists("antigravity")) diagnostics.push("antigravity: found, model runner not implemented yet");
  else diagnostics.push("antigravity: not found");

  return { models: [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug)), bySlug, diagnostics, codexProModel: codex.proModel };
}

export function baseModelSlug(slug: string): string {
  return slug.replace(THINKING_SUFFIX_RE, "");
}

export function resolveReachable(slug: string, report: ReachabilityReport): ReachableModel | undefined {
  const base = baseModelSlug(slug);
  const exact = report.bySlug.get(base);
  if (exact) return exact;

  const lower = base.toLowerCase();
  if (lower.startsWith("anthropic/claude-") && report.bySlug.has("claude/sonnet")) {
    const alias = lower.includes("opus") ? "claude/opus" : lower.includes("haiku") ? "claude/haiku" : "claude/sonnet";
    return report.bySlug.get(alias);
  }
  return undefined;
}

export function presetModelSpecs(preset: FusionPreset): FusionModelSpec[] {
  return [
    ...preset.models,
    ...(preset.judgeModel?.model ? [preset.judgeModel] : []),
    ...(preset.synthesizerModel?.model ? [preset.synthesizerModel] : []),
  ];
}

export function validatePreset(preset: FusionPreset, report: ReachabilityReport): PresetAvailability {
  const missingModels: string[] = [];
  const reasons: string[] = [];
  if (preset.models.length === 0) reasons.push("preset has no panel models");

  for (const spec of presetModelSpecs(preset)) {
    const slug = modelSpecToSlug(spec)!;
    const reachable = resolveReachable(slug, report);
    if (!reachable) {
      missingModels.push(spec.model);
      reasons.push(`${spec.model}: not reachable via pi, Claude Code, Codex, or Ollama`);
      continue;
    }
    if (spec.thinking && !reachable.thinkingOptions.includes(spec.thinking)) {
      reasons.push(`${spec.model}: thinking '${spec.thinking}' is not supported; available: ${reachable.thinkingOptions.join(", ")}`);
    }
  }

  return { preset, available: missingModels.length === 0 && reasons.length === 0, missingModels, reasons };
}

export function presetToFusionParams(preset: FusionPreset): {
  models: string[];
  panelSize?: number;
  judgeModel?: string;
  synthesizerModel?: string;
} {
  return {
    models: preset.models.map((m) => modelSpecToSlug(m)!).filter(Boolean),
    panelSize: preset.panelSize,
    judgeModel: modelSpecToSlug(preset.judgeModel),
    synthesizerModel: modelSpecToSlug(preset.synthesizerModel),
  };
}
