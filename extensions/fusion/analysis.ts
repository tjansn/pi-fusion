import type { FusionAnalysis } from "./types.ts";

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fence ? fence[1].trim() : trimmed;
}

function findFirstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function parseJsonObject(text: string): unknown | null {
  const stripped = stripCodeFence(text);
  try {
    return JSON.parse(stripped);
  } catch {
    const objectText = findFirstJsonObject(stripped);
    if (!objectText) return null;
    try {
      return JSON.parse(objectText);
    } catch {
      return null;
    }
  }
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function normalizeAnalysis(value: unknown): FusionAnalysis | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;

  const contradictions = Array.isArray(raw.contradictions)
    ? raw.contradictions
        .map((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return null;
          const obj = item as Record<string, unknown>;
          const stances = Array.isArray(obj.stances)
            ? obj.stances
                .map((stance) => {
                  if (!stance || typeof stance !== "object" || Array.isArray(stance)) return null;
                  const stanceObj = stance as Record<string, unknown>;
                  if (typeof stanceObj.model !== "string" || typeof stanceObj.stance !== "string") return null;
                  return { model: stanceObj.model, stance: stanceObj.stance };
                })
                .filter((stance): stance is { model: string; stance: string } => stance !== null)
            : [];
          if (typeof obj.topic !== "string") return null;
          return { topic: obj.topic, stances };
        })
        .filter((item): item is { topic: string; stances: Array<{ model: string; stance: string }> } => item !== null)
    : [];

  const partial_coverage = Array.isArray(raw.partial_coverage)
    ? raw.partial_coverage
        .map((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return null;
          const obj = item as Record<string, unknown>;
          if (typeof obj.point !== "string") return null;
          return { models: stringArray(obj.models), point: obj.point };
        })
        .filter((item): item is { models: string[]; point: string } => item !== null)
    : [];

  const unique_insights = Array.isArray(raw.unique_insights)
    ? raw.unique_insights
        .map((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return null;
          const obj = item as Record<string, unknown>;
          if (typeof obj.model !== "string" || typeof obj.insight !== "string") return null;
          return { model: obj.model, insight: obj.insight };
        })
        .filter((item): item is { model: string; insight: string } => item !== null)
    : [];

  return {
    consensus: stringArray(raw.consensus),
    contradictions,
    partial_coverage,
    unique_insights,
    blind_spots: stringArray(raw.blind_spots),
    synthesis_plan: stringArray(raw.synthesis_plan),
    confidence_notes: stringArray(raw.confidence_notes),
  };
}
