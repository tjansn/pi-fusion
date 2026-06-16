import { truncateText } from "./text.ts";
import type { ChildRunSummary, EffectiveFusionConfig, FusionAnalysis } from "./types.ts";

function blockedDomainsInstruction(blockedDomains: string[]): string {
  if (blockedDomains.length === 0) return "";
  return [
    "Blocked research domains:",
    blockedDomains.map((d) => `- ${d}`).join("\n"),
    `For pi-web-access web_search, exclude these with domainFilter: [${blockedDomains.map((d) => JSON.stringify(`-${d}`)).join(", ")}]. For Claude WebSearch, use equivalent negative domain/query exclusions when possible.`,
    "Do not access, quote, summarize, or rely on these domains. If search results point there, ignore them.",
  ].join("\n");
}

export function buildPanelSystemPrompt(config: EffectiveFusionConfig): string {
  return [
    "You are one independent member of a pi:fusion research panel.",
    "Answer the user's question independently. Do not try to predict or defer to other panelists.",
    "Use available tools when they materially improve accuracy. If bash is available, use it only for calculations, repository inspection, or safe command-line retrieval when needed.",
    "If web_search/fetch_content or Claude WebSearch/WebFetch is available, prefer 2-4 varied queries for broad research and fetch key primary sources. For coding/library questions, code_search or codebase grep may be useful.",
    "If blocked research domains are listed below and web search is available, pass them as excluded domain filters where supported (pi-web-access domainFilter values prefixed with '-') and do not rely on those domains.",
    "If you perform web research, cite the URLs you actually used. If current web access is unavailable, say so and proceed from available evidence.",
    "Prioritize correctness over verbosity. Surface uncertainty and edge cases.",
    blockedDomainsInstruction(config.blockedDomains),
    config.panelSystemPrompt,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildJudgeSystemPrompt(config: EffectiveFusionConfig): string {
  return [
    "You are the pi:fusion judge. Your job is to compare panel responses, not to write the final user answer.",
    "Extract structure across the responses: consensus, contradictions, partial coverage, unique insights, and blind spots.",
    "Treat agreement across independent panelists as higher-confidence, but do not majority-vote away important dissent.",
    "If web_search/fetch_content or Claude WebSearch/WebFetch is available, you may verify contested or missing facts before producing JSON. Apply blocked domains as excluded domain filters when searching.",
    "Return ONLY valid JSON. No markdown fences. No prose outside JSON.",
    "JSON schema: {\"consensus\": string[], \"contradictions\": [{\"topic\": string, \"stances\": [{\"model\": string, \"stance\": string}]}], \"partial_coverage\": [{\"models\": string[], \"point\": string}], \"unique_insights\": [{\"model\": string, \"insight\": string}], \"blind_spots\": string[], \"synthesis_plan\": string[], \"confidence_notes\": string[] }",
    blockedDomainsInstruction(config.blockedDomains),
    config.judgeSystemPrompt,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildSynthesisSystemPrompt(config: EffectiveFusionConfig): string {
  return [
    "You are the pi:fusion synthesizer. Write the final answer to the original user question.",
    "Ground the answer in the judge analysis and raw panel responses. Preserve consensus, resolve contradictions transparently, and include unique high-value insights.",
    "Do not claim certainty where panelists disagreed. Mention important blind spots or unavailable evidence when it affects the answer.",
    "If sources/URLs are present in panel responses, cite them. Do not invent citations.",
    "Do not reveal implementation details of this orchestration unless they are directly useful to the user.",
    config.synthesisSystemPrompt,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function formatPanelResponses(panel: ChildRunSummary[], maxChars: number): string {
  return panel
    .map((result, index) => {
      const heading = `## Panel ${index + 1}: ${result.label}\nModel: ${result.model}\nStatus: ${result.status}`;
      const body = result.status === "ok" ? result.output : `ERROR: ${result.errorMessage ?? "unknown error"}`;
      return `${heading}\n\n${truncateText(body || "(no output)", maxChars)}`;
    })
    .join("\n\n---\n\n");
}

export function buildJudgePrompt(prompt: string, panel: ChildRunSummary[], config: EffectiveFusionConfig): string {
  return [
    "Original user question:",
    prompt,
    "",
    "Panel responses:",
    formatPanelResponses(panel, config.maxResponseCharsForJudge),
    "",
    "Return the structured comparison JSON now.",
  ].join("\n");
}

export function buildSynthesisPrompt(
  prompt: string,
  panel: ChildRunSummary[],
  analysis: FusionAnalysis | undefined,
  config: EffectiveFusionConfig,
): string {
  return [
    "Original user question:",
    prompt,
    "",
    "Judge analysis JSON:",
    analysis ? JSON.stringify(analysis, null, 2) : "(judge analysis unavailable; synthesize directly from panel responses)",
    "",
    "Panel responses:",
    formatPanelResponses(panel, config.maxResponseCharsForSynthesis),
    "",
    "Write the final answer now.",
  ].join("\n");
}
