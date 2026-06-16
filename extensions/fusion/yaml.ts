import { spawnSync } from "node:child_process";

const RUBY_YAML_TO_JSON = String.raw`
require 'json'
require 'yaml'
input = STDIN.read
begin
  value = YAML.safe_load(input, permitted_classes: [], permitted_symbols: [], aliases: false)
rescue ArgumentError
  value = YAML.safe_load(input, [], [], false)
end
STDOUT.write(JSON.generate(value))
`;

export function parseYamlDocument(content: string, source = "YAML document"): unknown {
  const trimmed = content.trim();
  if (!trimmed) return null;

  // JSON is a YAML 1.2 subset. This cheap path keeps simple machine-authored
  // presets usable even on hosts without Ruby/Psych installed.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through to the real YAML parser for better diagnostics.
    }
  }

  const result = spawnSync("ruby", ["-e", RUBY_YAML_TO_JSON], {
    input: content,
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 1_000_000,
  });

  if (result.error) {
    const reason = result.error.message || String(result.error);
    throw new Error(
      `Cannot parse ${source}: Ruby with the standard Psych YAML parser is required for .yaml presets when no npm YAML dependency is bundled (${reason}).`,
    );
  }
  if (result.status !== 0) {
    const stderr = result.stderr?.trim();
    throw new Error(`Invalid YAML in ${source}: ${stderr || `ruby exited with code ${result.status}`}`);
  }

  try {
    return JSON.parse(result.stdout || "null");
  } catch (error) {
    throw new Error(`YAML parser produced invalid JSON for ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
