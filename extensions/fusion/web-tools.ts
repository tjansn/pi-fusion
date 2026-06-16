import { WEB_ACCESS_TOOL_NAMES } from "./constants.ts";
import { chooseRunner } from "./model-routing.ts";
import type { EffectiveFusionConfig, FusionWebAccessStatus } from "./types.ts";

export function isWebAccessTool(tool: string): boolean {
  return WEB_ACCESS_TOOL_NAMES.has(tool);
}

export function toolListHasWebAccess(tools: string[]): boolean {
  return tools.some(isWebAccessTool);
}

export function webAccessRequested(config: EffectiveFusionConfig): boolean {
  return toolListHasWebAccess([...config.panelTools, ...config.judgeTools, ...config.synthesisTools]);
}

export function piWebAccessNeeded(config: EffectiveFusionConfig): boolean {
  const panelNeedsPiWeb = toolListHasWebAccess(config.panelTools) && config.models.some((model) => chooseRunner(model, config).runner === "pi");
  const judgeNeedsPiWeb = toolListHasWebAccess(config.judgeTools) && chooseRunner(config.judgeModel, config).runner === "pi";
  const synthesisNeedsPiWeb = toolListHasWebAccess(config.synthesisTools) && chooseRunner(config.synthesizerModel, config).runner === "pi";
  return panelNeedsPiWeb || judgeNeedsPiWeb || synthesisNeedsPiWeb;
}

export function effectiveWebAccessStatus(
  supplied: FusionWebAccessStatus | undefined,
  config: EffectiveFusionConfig,
): FusionWebAccessStatus | undefined {
  const requested = webAccessRequested(config);
  const needsPiWeb = piWebAccessNeeded(config);
  const fallback: FusionWebAccessStatus = {
    requested,
    availableToolNames: [],
    activeToolNames: [],
    forwardedExtensions: [],
    suggestion: needsPiWeb
      ? "No pi web search tools were detected for pi child agents. Install pi-web-access with `pi install npm:pi-web-access` (or load it for a test run with `pi -e npm:pi-web-access`) to enable web_search/fetch_content/code_search in Fusion panel and judge agents. Claude child agents use Claude Code WebSearch/WebFetch instead."
      : undefined,
  };
  const status = supplied ? { ...supplied, requested, piChildNeedsWebAccess: needsPiWeb } : { ...fallback, piChildNeedsWebAccess: needsPiWeb };
  if (!requested || !needsPiWeb) return { ...status, suggestion: undefined };
  if (status.availableToolNames.length > 0 || status.forwardedExtensions.length > 0) return { ...status, suggestion: undefined };
  return status.suggestion ? status : { ...status, suggestion: fallback.suggestion };
}

export function toolsForRunner(tools: string[], runner: string, webAccess: FusionWebAccessStatus | undefined): string[] {
  if (runner !== "pi" || !toolListHasWebAccess(tools)) return tools;
  const availableWebTools = new Set(webAccess?.availableToolNames ?? []);
  if (availableWebTools.size === 0) return tools.filter((tool) => !WEB_ACCESS_TOOL_NAMES.has(tool));
  return tools.filter((tool) => !WEB_ACCESS_TOOL_NAMES.has(tool) || availableWebTools.has(tool));
}
