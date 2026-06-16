import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DynamicBorder } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Container, type SelectItem, SelectList, Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { MAX_MODELS, WEB_ACCESS_TOOL_NAMES } from "./constants.ts";
import { loadFusionConfig } from "./config.ts";
import {
  discoverReachableModels,
  loadFusionPresets,
  modelSpecToSlug,
  presetToFusionParams,
  resolveReachable,
  saveFusionPreset,
  type FusionModelSpec,
  type FusionPreset,
  type PresetAvailability,
  type ReachabilityReport,
  validatePreset,
} from "./presets.ts";
import {
  compactRunStatus,
  finalAnswerFromMessage,
  firstPromptLine,
  firstText,
  fusionProgressLines,
  renderFusionDetails,
  webStatusLine,
} from "./rendering.ts";
import { runFusion } from "./runner.ts";
import type { FusionRunDetails, FusionWebAccessStatus } from "./types.ts";

const FUSION_STATE_ENTRY = "pi-fusion-state";

type FusionMode = "manual" | "force";

const ToolList = Type.Array(Type.String({ description: "Tool name" }), {
  description: "Pi tool allowlist. Use [] to disable tools for that stage.",
});

const Thinking = StringEnum(["off", "minimal", "low", "medium", "high", "xhigh"] as const, {
  description: "Optional thinking/effort level forwarded to child pi or claude processes.",
});

const ChildRunner = StringEnum(["auto", "pi", "claude", "codex", "ollama"] as const, {
  description:
    "Child process runner. auto routes by model slug (pi, claude/..., codex/openai-pro, ollama); pi forces pi --mode json -p; claude forces claude -p; codex forces codex exec; ollama forces ollama run.",
});

const FusionParams = Type.Object({
  prompt: Type.String({
    description: "The research question / prompt to send unchanged to every panel model.",
  }),
  models: Type.Optional(
    Type.Array(Type.String({ description: "Model slug, e.g. anthropic/claude-sonnet-4-5" }), {
      minItems: 1,
      maxItems: MAX_MODELS,
      description:
        "Panel models. If omitted, pi-fusion uses ~/.pi/agent/fusion.json, .pi/fusion.json, or repeats the current model.",
    }),
  ),
  panelSize: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: MAX_MODELS,
      description:
        "Desired number of panel models when models is omitted. If models is supplied, its length is authoritative.",
    }),
  ),
  judgeModel: Type.Optional(
    Type.String({
      description:
        "Model slug used to extract consensus, contradictions, partial coverage, unique insights, and blind spots. Defaults to current model.",
    }),
  ),
  synthesizerModel: Type.Optional(
    Type.String({
      description: "Model slug used to write the final answer. Defaults to judgeModel/current model.",
    }),
  ),
  tools: Type.Optional(ToolList),
  panelTools: Type.Optional(ToolList),
  judgeTools: Type.Optional(ToolList),
  synthesisTools: Type.Optional(ToolList),
  cwd: Type.Optional(Type.String({ description: "Working directory for child pi processes. Relative to current cwd." })),
  maxConcurrency: Type.Optional(
    Type.Integer({ minimum: 1, maximum: MAX_MODELS, description: "Max panel subprocesses running concurrently." }),
  ),
  timeoutMs: Type.Optional(
    Type.Integer({ minimum: 1000, description: "Timeout for each child pi process in milliseconds." }),
  ),
  thinking: Type.Optional(Thinking),
  childRunner: Type.Optional(ChildRunner),
  anthropicRunner: Type.Optional(
    StringEnum(["auto", "pi", "claude"] as const, {
      description: "Runner preference for anthropic/claude model slugs. auto uses claude -p when Claude Code is installed, otherwise pi.",
    }),
  ),
  claudeCommand: Type.Optional(Type.String({ description: "Claude Code command to run when childRunner/anthropicRunner selects claude. Default: claude." })),
  claudePermissionMode: Type.Optional(
    Type.String({ description: "Optional Claude Code --permission-mode value for claude -p children, e.g. acceptEdits, dontAsk, default, auto, plan, bypassPermissions." }),
  ),
  panelSystemPrompt: Type.Optional(Type.String({ description: "Extra system instructions appended to panel agents." })),
  judgeSystemPrompt: Type.Optional(Type.String({ description: "Extra system instructions appended to the judge." })),
  synthesisSystemPrompt: Type.Optional(Type.String({ description: "Extra system instructions appended to the synthesizer." })),
  includeRawResponses: Type.Optional(
    Type.Boolean({
      description:
        "Keep the full final answer in tool details. Raw panel outputs are always saved to artifact files; details contain truncated copies.",
      default: false,
    }),
  ),
  presetName: Type.Optional(
    Type.String({
      description:
        "Name of a Fusion preset to apply. When provided, pi-fusion resolves the preset and uses its panel/judge/synthesizer models instead of explicit model arguments.",
    }),
  ),
});

type FusionParamsType = Static<typeof FusionParams>;

function discoverWebAccess(pi: ExtensionAPI): FusionWebAccessStatus {
  const availableToolNames = new Set<string>();
  const activeToolNames = new Set<string>();
  const forwardedExtensions = new Set<string>();
  const active = new Set(pi.getActiveTools());

  for (const tool of pi.getAllTools()) {
    if (!WEB_ACCESS_TOOL_NAMES.has(tool.name)) continue;

    const sourceInfo = (tool as any).sourceInfo;
    const path = typeof sourceInfo?.path === "string" ? sourceInfo.path : "";
    const isForwardableTemporary = Boolean(
      sourceInfo?.scope === "temporary" && path && !path.startsWith("<") && existsSync(path),
    );
    if (isForwardableTemporary) forwardedExtensions.add(path);

    // SDK-only/custom in-memory tools cannot be recreated in subprocess children.
    // Count tools that child pi processes can either auto-discover (user/project/package)
    // or receive via forwarded temporary extension paths.
    const isChildReachable = Boolean(sourceInfo) && sourceInfo?.source !== "sdk" && sourceInfo?.scope !== "temporary";
    if (!isChildReachable && !isForwardableTemporary) continue;

    availableToolNames.add(tool.name);
    if (active.has(tool.name)) activeToolNames.add(tool.name);
  }

  return {
    requested: false,
    availableToolNames: [...availableToolNames].sort(),
    activeToolNames: [...activeToolNames].sort(),
    forwardedExtensions: [...forwardedExtensions].sort(),
    suggestion:
      availableToolNames.size === 0
        ? "No pi web search tools are loaded. Install pi-web-access with `pi install npm:pi-web-access` (or test with `pi -e npm:pi-web-access`) to give Fusion panel and judge agents web_search/fetch_content/code_search."
        : undefined,
  };
}

function modelSlugFromCtx(ctx: ExtensionContext): string | undefined {
  const model = (ctx as any).model;
  if (!model) return undefined;
  if (typeof model.provider === "string" && typeof model.id === "string") return `${model.provider}/${model.id}`;
  if (typeof model.id === "string") return model.id;
  if (typeof model.name === "string") return model.name;
  return undefined;
}

async function selectFusionItem(
  ctx: ExtensionContext,
  title: string,
  items: SelectItem[],
  emptyMessage = "No items available.",
): Promise<string | null> {
  if (ctx.mode !== "tui") {
    const first = items[0]?.value;
    return typeof first === "string" ? first : null;
  }
  if (items.length === 0) {
    ctx.ui.notify(emptyMessage, "warning");
    return null;
  }

  return ctx.ui.custom<string | null>((tui, theme, _kb, done) => {
    const container = new Container();
    container.addChild(new DynamicBorder((s: string) => theme.fg("accent", s)));
    container.addChild(new Text(theme.fg("accent", theme.bold(title)), 1, 0));
    const selectList = new SelectList(items, Math.min(Math.max(items.length, 4), 14), {
      selectedPrefix: (text) => theme.fg("accent", text),
      selectedText: (text) => theme.fg("accent", text),
      description: (text) => theme.fg("muted", text),
      scrollInfo: (text) => theme.fg("dim", text),
      noMatch: (text) => theme.fg("warning", text),
    });
    selectList.onSelect = (item) => done(String(item.value));
    selectList.onCancel = () => done(null);
    container.addChild(selectList);
    container.addChild(new Text(theme.fg("dim", "↑↓ navigate • type to search • enter select • esc cancel"), 1, 0));
    container.addChild(new DynamicBorder((s: string) => theme.fg("accent", s)));
    return {
      render(width: number) {
        return container.render(width);
      },
      invalidate() {
        container.invalidate();
      },
      handleInput(data: string) {
        selectList.handleInput(data);
        tui.requestRender();
      },
    };
  });
}

function presetDescription(availability: PresetAvailability): string {
  const p = availability.preset;
  const models = p.models.map((m) => modelSpecToSlug(m)).filter(Boolean).join(", ") || "no panel models";
  const judge = modelSpecToSlug(p.judgeModel) ?? "default";
  const synth = modelSpecToSlug(p.synthesizerModel) ?? "default";
  const panelSize = (p.panelSize ?? p.models.length) || "?";
  const base = `${p.scope} · panel ${panelSize}: ${models} · judge ${judge} · synth ${synth}`;
  return availability.available ? base : `${base} · missing: ${availability.missingModels.join(", ") || availability.reasons.join("; ")}`;
}

async function executeFusion(
  params: FusionParamsType,
  signal: AbortSignal | undefined,
  onUpdate: ((partial: any) => void) | undefined,
  ctx: ExtensionContext,
  webAccess: FusionWebAccessStatus,
  options: { skipConfirm?: boolean } = {},
) {
  const config = loadFusionConfig({ cwd: ctx.cwd, isProjectTrusted: () => ctx.isProjectTrusted() });
  if (!options.skipConfirm && config.confirmBeforeRun && ctx.mode === "tui") {
    const explicitModels = params.models?.length ? params.models : undefined;
    const configuredModels = config.panelModels.length ? config.panelModels : undefined;
    const panelSize = explicitModels?.length ?? params.panelSize ?? configuredModels?.length ?? config.defaultPanelSize;
    const panelSummary = explicitModels
      ? explicitModels.join(", ")
      : configuredModels
        ? configuredModels.slice(0, panelSize).join(", ")
        : `current model × ${panelSize}`;
    const ok = await ctx.ui.confirm(
      "Run pi:fusion?",
      [
        `Prompt: ${firstPromptLine(params.prompt, 220)}`,
        `Panel: ${panelSummary}`,
        `Judge: ${params.judgeModel ?? config.judgeModel ?? "current/default"}`,
        `Synthesis: ${params.synthesizerModel ?? config.synthesizerModel ?? params.judgeModel ?? config.judgeModel ?? "current/default"}`,
        `Concurrency: ${params.maxConcurrency ?? config.maxConcurrency}`,
        "",
        "This can spawn multiple agents, use your configured credentials, and incur API/subscription costs.",
      ].join("\n"),
    );
    if (!ok) {
      return {
        content: [{ type: "text" as const, text: "pi:fusion cancelled by user." }],
        details: undefined,
      };
    }
  }

  const result = await runFusion({ ...params, childExtensions: webAccess.forwardedExtensions }, {
    cwd: ctx.cwd,
    currentModelSlug: modelSlugFromCtx(ctx),
    sessionManager: ctx.sessionManager,
    signal,
    config,
    projectTrusted: ctx.isProjectTrusted(),
    webAccess,
    onUpdate(details, text) {
      onUpdate?.({ content: [{ type: "text", text }], details });
    },
  });

  return {
    content: [{ type: "text" as const, text: result.finalAnswer }],
    details: result.details,
  };
}

export default function piFusionExtension(pi: ExtensionAPI) {
  // Recursion protection: child panel/judge/synth pi processes load normal
  // extensions, but must not see pi_fusion as a tool they can call again.
  if (Number(process.env.PI_FUSION_DEPTH ?? "0") > 0) return;

  let reachable: ReachabilityReport | undefined;
  let presets: FusionPreset[] = [];
  let availability: PresetAvailability[] = [];
  let activePreset: FusionPreset | undefined;
  let fusionMode: FusionMode = "manual";
  let startupFlowShown = false;

  function refreshPresetState(ctx: ExtensionContext) {
    const config = loadFusionConfig({ cwd: ctx.cwd, isProjectTrusted: () => ctx.isProjectTrusted() });
    reachable = discoverReachableModels(pi, ctx, {
      claudeCommand: config.claudeCommand,
      codexCommand: config.codexCommand,
      ollamaCommand: config.ollamaCommand,
    });
    presets = loadFusionPresets(ctx.cwd, ctx.isProjectTrusted());
    availability = presets.map((preset) => validatePreset(preset, reachable!));
  }

  function normalizeFusionMode(value: string | undefined): FusionMode | undefined {
    const normalized = value?.trim().toLowerCase();
    return normalized === "manual" || normalized === "force" ? normalized : undefined;
  }

  function availablePresetByName(name: string): PresetAvailability | undefined {
    return availability.find((entry) => entry.preset.name === name);
  }

  function requireAvailablePreset(ctx: ExtensionContext, name: string): FusionPreset {
    refreshPresetState(ctx);
    const chosen = availablePresetByName(name);
    if (!chosen) {
      throw new Error(`Unknown Fusion preset "${name}". Available: ${availability.map((a) => a.preset.name).join(", ") || "none"}`);
    }
    if (!chosen.available) {
      throw new Error(`Preset "${chosen.preset.name}" unavailable: ${chosen.reasons.join("; ")}`);
    }
    return chosen.preset;
  }

  function paramsWithPreset(params: FusionParamsType, ctx: ExtensionContext, preset = activePreset): FusionParamsType {
    const selectedPreset = params.presetName ? requireAvailablePreset(ctx, params.presetName) : preset;
    if (!selectedPreset) return params;

    const presetParams = presetToFusionParams(selectedPreset);
    return {
      ...params,
      presetName: selectedPreset.name,
      // A selected or named preset is authoritative for the panel. Explicit model
      // arguments from the caller are intentionally ignored to avoid accidental
      // bypass of the visible Fusion preset.
      panelSize: presetParams.panelSize,
      models: presetParams.models,
      judgeModel: presetParams.judgeModel ?? params.judgeModel,
      synthesizerModel: presetParams.synthesizerModel ?? params.synthesizerModel,
    };
  }

  function persistFusionState() {
    pi.appendEntry(FUSION_STATE_ENTRY, {
      presetName: activePreset?.name,
      mode: fusionMode,
      timestamp: Date.now(),
    });
  }

  function restoreFusionState(ctx: ExtensionContext) {
    activePreset = undefined;
    fusionMode = "manual";

    const stateEntry = ctx.sessionManager
      .getEntries()
      .filter((entry: { type?: string; customType?: string }) => entry.type === "custom" && entry.customType === FUSION_STATE_ENTRY)
      .pop() as { data?: { presetName?: string; mode?: string } } | undefined;

    const restoredMode = normalizeFusionMode(stateEntry?.data?.mode);
    if (restoredMode) fusionMode = restoredMode;

    const restoredPresetName = stateEntry?.data?.presetName;
    if (restoredPresetName) {
      const chosen = availability.find((entry) => entry.preset.name === restoredPresetName);
      if (chosen?.available) activePreset = chosen.preset;
      else ctx.ui.notify(`Saved Fusion preset "${restoredPresetName}" is unavailable; Fusion preset state cleared.`, "warning");
    }

    if (!activePreset && fusionMode === "force") fusionMode = "manual";
  }

  function configRequestsWebTools(ctx: ExtensionContext): boolean {
    const config = loadFusionConfig({ cwd: ctx.cwd, isProjectTrusted: () => ctx.isProjectTrusted() });
    return [...config.panelTools, ...config.judgeTools, ...config.synthesisTools].some((tool) => WEB_ACCESS_TOOL_NAMES.has(tool));
  }

  function updateWebStatus(ctx: ExtensionContext) {
    if (!configRequestsWebTools(ctx)) {
      ctx.ui.setStatus("pi-fusion-web", undefined);
      return;
    }
    const web = discoverWebAccess(pi);
    if (web.availableToolNames.length > 0) {
      ctx.ui.setStatus("pi-fusion-web", ctx.ui.theme.fg("success", `fusion-web:${web.availableToolNames.length}`));
    } else {
      ctx.ui.setStatus("pi-fusion-web", ctx.ui.theme.fg("warning", "fusion-web:off"));
    }
  }

  function updateFusionStatus(ctx: ExtensionContext) {
    if (activePreset) ctx.ui.setStatus("pi-fusion-preset", ctx.ui.theme.fg("accent", `fusion:${activePreset.name} ${fusionMode}`));
    else ctx.ui.setStatus("pi-fusion-preset", undefined);
  }

  async function selectThinkingForModel(ctx: ExtensionContext, model: string): Promise<FusionModelSpec | null> {
    const report = reachable ?? discoverReachableModels(pi, ctx);
    const reachableModel = resolveReachable(model, report);
    const options = reachableModel?.thinkingOptions ?? ["off"];
    if (options.length <= 1) return { model, thinking: options[0] === "off" ? undefined : options[0] };
    const selected = await selectFusionItem(
      ctx,
      `Thinking effort for ${model}`,
      options.map((value) => ({ value, label: value, description: value === "max" ? "maximum effort where supported" : undefined })),
    );
    if (!selected) return null;
    return { model, thinking: selected as FusionModelSpec["thinking"] };
  }

  async function selectReachableModel(ctx: ExtensionContext, title: string): Promise<FusionModelSpec | null> {
    const report = reachable ?? discoverReachableModels(pi, ctx);
    const selected = await selectFusionItem(
      ctx,
      title,
      report.models.map((model) => ({
        value: model.slug,
        label: model.label,
        description: `${model.description} · thinking: ${model.thinkingOptions.join("/")}`,
      })),
      "No reachable models detected.",
    );
    if (!selected) return null;
    return selectThinkingForModel(ctx, selected);
  }

  async function createPresetFlow(ctx: ExtensionContext, options: { explainNoPresets?: boolean } = {}): Promise<FusionPreset | undefined> {
    if (ctx.mode !== "tui") {
      ctx.ui.notify("Fusion preset creation requires TUI mode. Create YAML under ~/.pi/agent/fusion-presets/ and /reload.", "warning");
      return undefined;
    }
    refreshPresetState(ctx);
    const isFirstPreset = presets.length === 0;
    if (options.explainNoPresets && isFirstPreset) {
      ctx.ui.notify("No pi:fusion preset is available. We need to set one up now; the first step is naming the preset.", "info");
    }
    const nameInput = await ctx.ui.input(
      isFirstPreset ? "No pi:fusion preset available — name the new preset" : "New pi-fusion preset",
      isFirstPreset ? "first step: preset name, e.g. deep-research" : "preset name, e.g. deep-research",
    );
    const name = nameInput?.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "");
    if (!name) return undefined;

    const panelSizeChoice = await selectFusionItem(
      ctx,
      "Panel size",
      Array.from({ length: MAX_MODELS }, (_, i) => ({ value: String(i + 1), label: `${i + 1} panel model${i === 0 ? "" : "s"}` })),
    );
    if (!panelSizeChoice) return undefined;
    const panelSize = Number.parseInt(panelSizeChoice, 10);
    const models: FusionModelSpec[] = [];
    for (let i = 0; i < panelSize; i++) {
      const model = await selectReachableModel(ctx, `Panel model ${i + 1}/${panelSize}`);
      if (!model) return undefined;
      models.push(model);
    }
    const judgeModel = await selectReachableModel(ctx, "Judge model");
    if (!judgeModel) return undefined;
    const synthesizerModel = await selectReachableModel(ctx, "Synthesizer model");
    if (!synthesizerModel) return undefined;

    const scopeChoice = await selectFusionItem(
      ctx,
      "Save preset where?",
      [
        { value: "user", label: "User preset", description: "~/.pi/agent/fusion-presets" },
        ...(ctx.isProjectTrusted()
          ? [{ value: "project", label: "Project preset", description: ".pi/fusion-presets" }]
          : []),
      ],
    );
    if (!scopeChoice) return undefined;

    const preset: FusionPreset = {
      name,
      path: "",
      scope: scopeChoice as "user" | "project",
      panelSize,
      models,
      judgeModel,
      synthesizerModel,
    };
    const path = saveFusionPreset(ctx.cwd, preset, preset.scope);
    const saved = { ...preset, path };
    ctx.ui.notify(`Saved pi-fusion preset: ${path}`, "info");
    refreshPresetState(ctx);
    return saved;
  }

  async function showPresetSelector(ctx: ExtensionContext, allowCreate = true): Promise<void> {
    refreshPresetState(ctx);
    if (availability.length === 0 && allowCreate) {
      activePreset = await createPresetFlow(ctx, { explainNoPresets: true });
      if (!activePreset) fusionMode = "manual";
      persistFusionState();
      updateFusionStatus(ctx);
      updateWebStatus(ctx);
      return;
    }
    const items: SelectItem[] = availability.map((entry) => ({
      value: entry.preset.name,
      label: `${entry.available ? "✓" : "✗"} ${entry.preset.name}${activePreset?.name === entry.preset.name ? " (active)" : ""}`,
      description: presetDescription(entry),
    }));
    if (allowCreate) items.push({ value: "__create__", label: "+ Create new Fusion preset", description: "Guided TUI flow; saves YAML preset file" });
    items.push({ value: "__none__", label: "(no preset)", description: "Use tool/config/default model resolution" });

    const selected = await selectFusionItem(ctx, "pi:fusion presets", items);
    if (!selected) return;
    if (selected === "__none__") {
      activePreset = undefined;
      fusionMode = "manual";
      persistFusionState();
      updateFusionStatus(ctx);
      updateWebStatus(ctx);
      return;
    }
    if (selected === "__create__") {
      activePreset = await createPresetFlow(ctx);
      if (!activePreset) fusionMode = "manual";
      persistFusionState();
      updateFusionStatus(ctx);
      updateWebStatus(ctx);
      return;
    }
    const chosen = availability.find((entry) => entry.preset.name === selected);
    if (!chosen) return;
    if (!chosen.available) {
      ctx.ui.notify(`Preset "${chosen.preset.name}" unavailable: ${chosen.reasons.join("; ")}`, "warning");
      return;
    }
    activePreset = chosen.preset;
    ctx.ui.notify(`pi:fusion preset selected: ${activePreset.name}`, "info");
    persistFusionState();
    updateFusionStatus(ctx);
    updateWebStatus(ctx);
  }

  function parseFusionCommandArgs(args: string): { prompt: string; preset?: FusionPreset; error?: string } {
    const trimmed = args.trim();
    if (!trimmed) return { prompt: "" };

    const quoted = trimmed.match(/^(?:'([^']+)'|"([^"]+)")\s+([\s\S]+)$/);
    const first = quoted ? (quoted[1] ?? quoted[2] ?? "") : trimmed.split(/\s+/, 1)[0] ?? "";
    const rest = quoted ? quoted[3].trim() : trimmed.slice(first.length).trim();

    const chosen = first ? availablePresetByName(first) : undefined;
    if (!chosen) return { prompt: trimmed };
    if (!chosen.available) return { prompt: rest, error: `Preset "${chosen.preset.name}" unavailable: ${chosen.reasons.join("; ")}` };
    if (!rest) return { prompt: "", error: `Usage: /fusion ${chosen.preset.name} <research question>` };
    return { prompt: rest, preset: chosen.preset };
  }

  pi.registerTool({
    name: "pi_fusion",
    label: "Pi Fusion",
    description: [
      "Run a Fusion-style multi-model panel for hard research or high-stakes questions.",
      "The tool fans the same prompt out to customizable pi or claude child agents in parallel, judges consensus/contradictions/coverage/unique insights/blind spots, then synthesizes a final answer.",
      "If web_search/fetch_content/code_search are already available, Fusion forwards them to child pi agents; otherwise it suggests installing pi-web-access. Anthropic/claude models can run through claude -p subagent sessions when configured or auto-detected.",
      "Use for deep research, architecture decisions, multi-domain critique, compare/contrast prompts, or when the cost of being wrong outweighs extra model calls. Avoid for simple tactical prompts.",
    ].join(" "),
    promptSnippet:
      "Run a Fusion-style multi-model panel: parallel pi/claude child agents answer the same prompt, a judge extracts consensus/contradictions/coverage/unique insights/blind spots, then a synthesizer writes the final answer.",
    promptGuidelines: [
      "Use pi_fusion for hard research, architecture decisions, multi-domain critique, compare/contrast prompts, and high-stakes answers that benefit from multiple model perspectives.",
      "Do not use pi_fusion for simple tactical prompts, trivial edits, or questions where a single normal answer is sufficient.",
      "When calling pi_fusion, pass the user's actual research question in the prompt field. Use presetName when the user names a Fusion preset. If the user has selected a Fusion preset, omit models; the selected/named preset is authoritative."
    ],
    parameters: FusionParams,
    prepareArguments(args): FusionParamsType {
      if (!args || typeof args !== "object") return args as FusionParamsType;
      const input = args as Record<string, unknown>;
      if (typeof input.prompt === "string") return args as FusionParamsType;
      if (typeof input.question === "string") return { ...input, prompt: input.question } as FusionParamsType;
      if (typeof input.query === "string") return { ...input, prompt: input.query } as FusionParamsType;
      return args as FusionParamsType;
    },
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      return executeFusion(paramsWithPreset(params, ctx), signal, onUpdate, ctx, discoverWebAccess(pi));
    },
    renderCall(args, theme) {
      const models = Array.isArray(args.models) && args.models.length > 0 ? args.models : activePreset ? activePreset.models.map((m) => modelSpecToSlug(m)).filter(Boolean) : ["configured/current panel"];
      const prompt = typeof args.prompt === "string" ? args.prompt : "";
      const presetName = typeof args.presetName === "string" ? args.presetName : activePreset?.name;
      const title = `pi:fusion${presetName ? ` '${presetName}'` : ""}`;
      const preview = prompt.split("\n").find((line: string) => line.trim()) ?? "";
      return new Text(
        `${theme.fg("toolTitle", theme.bold(title))} ${theme.fg("accent", `${models.length} model${models.length === 1 ? "" : "s"}`)}\n${theme.fg("dim", preview.slice(0, 140))}`,
        0,
        0,
      );
    },
    renderResult(result, options, theme) {
      return renderFusionDetails(result.details as FusionRunDetails | undefined, firstText(result), options, theme);
    },
  });

  pi.registerCommand("fusion", {
    description: "Force a pi:fusion run: /fusion [preset-name] <research question>",
    handler: async (args, ctx) => {
      refreshPresetState(ctx);
      const parsed = parseFusionCommandArgs(args);
      if (parsed.error) {
        ctx.ui.notify(parsed.error, "warning");
        return;
      }
      const prompt = parsed.prompt.trim();
      if (!prompt) {
        ctx.ui.notify("Usage: /fusion [preset-name] <research question>", "warning");
        return;
      }

      ctx.ui.setStatus("pi-fusion", "fusion starting…");
      updateWebStatus(ctx);
      try {
        const result = await executeFusion(paramsWithPreset({ prompt }, ctx, parsed.preset), undefined, (partial) => {
          const details = partial.details as FusionRunDetails | undefined;
          if (!details) return;
          ctx.ui.setStatus("pi-fusion", compactRunStatus(details));
          ctx.ui.setWidget("pi-fusion", fusionProgressLines(details, {
            includePrompt: true,
            includeDraft: true,
            maxDraftChars: 6000,
            includeArtifacts: true,
          }));
        }, ctx, discoverWebAccess(pi));

        pi.sendMessage({
          customType: "pi_fusion_result",
          content: firstText(result),
          display: true,
          details: result.details,
        });
      } catch (error) {
        ctx.ui.notify(`pi:fusion failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      } finally {
        ctx.ui.setStatus("pi-fusion", undefined);
        ctx.ui.setWidget("pi-fusion", undefined);
      }
    },
  });

  pi.registerCommand("fusion-preset", {
    description: "Select or inspect pi:fusion YAML presets. Usage: /fusion-preset [name] [manual|force]",
    handler: async (args, ctx) => {
      refreshPresetState(ctx);
      const trimmed = args.trim();
      if (trimmed) {
        const parts = trimmed.split(/\s+/).filter(Boolean);
        const modeArg = parts.length > 1 ? normalizeFusionMode(parts.at(-1)) : undefined;
        if (parts.length > 1 && !modeArg) {
          ctx.ui.notify("Usage: /fusion-preset <preset-name> [manual|force]", "warning");
          return;
        }
        const name = modeArg ? parts.slice(0, -1).join(" ") : trimmed;
        if (["none", "off", "clear"].includes(name.toLowerCase())) {
          activePreset = undefined;
          fusionMode = "manual";
          persistFusionState();
          updateFusionStatus(ctx);
          updateWebStatus(ctx);
          ctx.ui.notify("pi:fusion preset cleared", "info");
          return;
        }

        const chosen = availability.find((entry) => entry.preset.name === name);
        if (!chosen) {
          ctx.ui.notify(`Unknown Fusion preset "${name}". Available: ${availability.map((a) => a.preset.name).join(", ") || "none"}`, "warning");
          return;
        }
        if (!chosen.available) {
          ctx.ui.notify(`Preset "${name}" unavailable: ${chosen.reasons.join("; ")}`, "warning");
          return;
        }
        activePreset = chosen.preset;
        if (modeArg) fusionMode = modeArg;
        persistFusionState();
        updateFusionStatus(ctx);
        updateWebStatus(ctx);
        ctx.ui.notify(`pi:fusion preset selected: ${name} ${fusionMode}`, "info");
        return;
      }
      await showPresetSelector(ctx);
    },
  });

  pi.registerCommand("fusion-mode", {
    description: "Set pi:fusion routing mode for the selected preset: /fusion-mode manual|force",
    handler: async (args, ctx) => {
      const mode = normalizeFusionMode(args.trim());
      if (!mode) {
        ctx.ui.notify(`Current pi:fusion mode: ${fusionMode}. Usage: /fusion-mode manual|force`, "info");
        return;
      }
      if (mode === "force" && !activePreset) {
        ctx.ui.notify("Select a Fusion preset before enabling force mode: /fusion-preset <name> force", "warning");
        return;
      }
      fusionMode = mode;
      persistFusionState();
      updateFusionStatus(ctx);
      updateWebStatus(ctx);
      ctx.ui.notify(`pi:fusion mode: ${fusionMode}`, "info");
    },
  });

  pi.registerCommand("fusion-preset-new", {
    description: "Create a new pi:fusion YAML preset with a TUI wizard",
    handler: async (_args, ctx) => {
      activePreset = await createPresetFlow(ctx);
      if (!activePreset) fusionMode = "manual";
      persistFusionState();
      updateFusionStatus(ctx);
      updateWebStatus(ctx);
    },
  });

  pi.registerCommand("fusion-preset-reload", {
    description: "Reload pi:fusion presets and reachable model inventory",
    handler: async (_args, ctx) => {
      const activeName = activePreset?.name;
      refreshPresetState(ctx);
      if (activeName) {
        const chosen = availability.find((entry) => entry.preset.name === activeName);
        if (chosen?.available) activePreset = chosen.preset;
        else {
          activePreset = undefined;
          fusionMode = "manual";
          persistFusionState();
          ctx.ui.notify(`Active Fusion preset "${activeName}" is no longer available; cleared.`, "warning");
        }
      }
      updateFusionStatus(ctx);
      updateWebStatus(ctx);
      ctx.ui.notify(`Loaded ${presets.length} Fusion preset(s); reachable models: ${reachable?.models.length ?? 0}`, "info");
    },
  });

  pi.registerCommand("fusion-models", {
    description: "Show reachable models for pi:fusion",
    handler: async (_args, ctx) => {
      refreshPresetState(ctx);
      const report = reachable!;
      const lines = [
        `Reachable pi:fusion models: ${report.models.length}`,
        "",
        ...report.models.map((model) => `- ${model.slug} [${model.runner}] thinking=${model.thinkingOptions.join("/")} — ${model.description}`),
        "",
        "Diagnostics:",
        ...report.diagnostics.map((d) => `- ${d}`),
      ];
      if (ctx.mode === "tui") ctx.ui.setWidget("pi-fusion-models", lines);
      else console.log(lines.join("\n"));
    },
  });

  pi.registerCommand("fusion-web", {
    description: "Check pi:fusion web-search availability for child pi agents",
    handler: async (_args, ctx) => {
      const config = loadFusionConfig({ cwd: ctx.cwd, isProjectTrusted: () => ctx.isProjectTrusted() });
      const web = discoverWebAccess(pi);
      const requested = [...config.panelTools, ...config.judgeTools, ...config.synthesisTools].filter((tool) => WEB_ACCESS_TOOL_NAMES.has(tool));
      const lines = [
        "pi:fusion web-search check",
        `requested by config: ${requested.length ? Array.from(new Set(requested)).join(", ") : "no"}`,
        webStatusLine({ ...web, requested: requested.length > 0, piChildNeedsWebAccess: requested.length > 0 }) ?? "web(pi): unchecked",
        `loaded child-reachable tools: ${web.availableToolNames.join(", ") || "none"}`,
        `active in parent: ${web.activeToolNames.join(", ") || "none"}`,
        `forwarded temporary extensions: ${web.forwardedExtensions.join(", ") || "none"}`,
        requested.length > 0 && web.suggestion ? `suggestion: ${web.suggestion}` : "",
      ].filter(Boolean);
      updateWebStatus(ctx);
      if (ctx.mode === "tui") ctx.ui.setWidget("pi-fusion-web", lines);
      else console.log(lines.join("\n"));
    },
  });

  pi.on("input", async (event, ctx) => {
    if (fusionMode !== "force" || !activePreset) return { action: "continue" };
    if (event.source === "extension") return { action: "continue" };
    if (event.streamingBehavior) return { action: "continue" };

    const prompt = event.text.trim();
    if (!prompt || prompt.startsWith("/")) return { action: "continue" };
    if (event.images?.length) {
      ctx.ui.notify("pi:fusion force mode currently handles text-only prompts; continuing with the normal agent.", "warning");
      return { action: "continue" };
    }

    ctx.ui.setStatus("pi-fusion", "fusion starting…");
    updateWebStatus(ctx);
    try {
      const result = await executeFusion(
        paramsWithPreset({ prompt, presetName: activePreset.name }, ctx, activePreset),
        ctx.signal,
        (partial) => {
          const details = partial.details as FusionRunDetails | undefined;
          if (!details) return;
          ctx.ui.setStatus("pi-fusion", compactRunStatus(details));
          ctx.ui.setWidget("pi-fusion", fusionProgressLines(details, {
            includePrompt: true,
            includeDraft: true,
            maxDraftChars: 6000,
            includeArtifacts: true,
          }));
        },
        ctx,
        discoverWebAccess(pi),
        { skipConfirm: true },
      );

      pi.sendMessage({
        customType: "pi_fusion_result",
        content: firstText(result),
        display: true,
        details: result.details,
      });
    } catch (error) {
      ctx.ui.notify(`pi:fusion failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      ctx.ui.setStatus("pi-fusion", undefined);
      ctx.ui.setWidget("pi-fusion", undefined);
      updateFusionStatus(ctx);
    }

    return { action: "handled" };
  });

  pi.on("session_start", async (event, ctx) => {
    refreshPresetState(ctx);
    restoreFusionState(ctx);
    updateFusionStatus(ctx);
    updateWebStatus(ctx);

    const config = loadFusionConfig({ cwd: ctx.cwd, isProjectTrusted: () => ctx.isProjectTrusted() });
    if (!config.startupUi) return;
    if (startupFlowShown || ctx.mode !== "tui") return;
    if (event.reason !== "startup" && event.reason !== "reload") return;
    startupFlowShown = true;

    if (presets.length === 0) {
      const created = await createPresetFlow(ctx, { explainNoPresets: true });
      if (created) activePreset = created;
      if (!activePreset) fusionMode = "manual";
      persistFusionState();
      updateFusionStatus(ctx);
      updateWebStatus(ctx);
      return;
    }

    await showPresetSelector(ctx);
    updateWebStatus(ctx);
  });

  pi.registerMessageRenderer("pi_fusion_result", (message, options, theme) => {
    return renderFusionDetails(
      message.details as FusionRunDetails | undefined,
      finalAnswerFromMessage(message as any),
      options,
      theme,
    );
  });
}
