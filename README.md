# pi-fusion

Fusion-style multi-model research panels for [pi](https://pi.dev).

`pi_fusion` fans one prompt out to multiple isolated child agents, compares their answers with a judge pass, then asks a synthesizer model to write the final answer. It is useful for deep research, architecture decisions, benchmark comparisons, and other high-stakes questions where independent model perspectives are worth the extra cost.

## Install from GitHub

```bash
pi install git:github.com/tjansn/pi-fusion@v0.1.0
# or try without installing
pi -e git:github.com/tjansn/pi-fusion@v0.1.0
```

For local development from this checkout:

```bash
pi -e .
pi install .
```

## Quick start

```text
/fusion Compare GAIA, BrowseComp, FRAM, and other benchmarks for evaluating agentic deep-research systems.
```

Use a preset by name:

```text
/fusion deep-research What is currently the best benchmark for evaluating agentic deep research systems?
```

Or let the model call the tool when the question benefits from multiple independent model perspectives. To make routing deterministic, select a preset and enable force mode:

```text
/fusion-preset deep-research force
```

When the footer shows `fusion:deep-research force`, normal text prompts are intercepted and run through that Fusion preset instead of relying on the main model to choose the tool.

## What you see while it runs

pi-fusion renders a live TUI widget/tool row with:

- selected preset and original prompt
- exact harness + model for every panelist, judge, and synthesizer (`pi/...`, `claude code/...`, `codex/...`, `ollama/...`)
- stage status (`pending`, `running`, `ok`, `error`)
- turns, input/output/cache tokens, known API cost, and elapsed time
- artifact directory for prompts, child sessions, raw outputs, analysis JSON, and final answer
- whether pi web-search tools are available to child pi agents

Useful diagnostics:

```text
/fusion-web      # check web_search/fetch_content/code_search availability
/fusion-models   # show reachable pi, Claude Code, Codex, and Ollama models
```

## Commands

```text
/fusion [preset-name] <question>        Run a Fusion panel immediately
/fusion-preset [name] [manual|force]    Select a preset and optional routing mode
/fusion-mode manual|force               Toggle deterministic Fusion routing for the selected preset
/fusion-preset-new                      Create a YAML preset with a TUI wizard
/fusion-preset-reload                   Reload presets/model inventory
/fusion-models                          Show reachable models
/fusion-web                             Check pi web-search availability
```

## Tool

The extension registers the `pi_fusion` tool. `presetName` is functional: if present, pi-fusion resolves that YAML preset and uses its panel/judge/synthesizer models instead of caller-supplied `models`.

Key parameters:

```json
{
  "prompt": "The research question",
  "presetName": "deep-research",
  "models": ["anthropic/claude-sonnet-4-5", "google/gemini-3-flash-preview"],
  "panelSize": 3,
  "judgeModel": "anthropic/claude-opus-4-5",
  "synthesizerModel": "anthropic/claude-opus-4-5",
  "panelTools": ["read", "grep", "find", "ls", "web_search", "fetch_content", "get_search_content", "code_search"],
  "judgeTools": ["read", "grep", "find", "ls", "web_search", "fetch_content", "get_search_content", "code_search"],
  "synthesisTools": [],
  "childRunner": "auto",
  "anthropicRunner": "auto",
  "maxConcurrency": 4,
  "timeoutMs": 900000
}
```

## Runners and model slugs

- `childRunner: "pi"` forces `pi --mode json -p` children.
- `childRunner: "claude"` forces `claude -p --output-format stream-json` children.
- `childRunner: "codex"` forces `codex exec --json` children.
- `childRunner: "ollama"` forces `ollama run` children.
- `childRunner: "auto"` routes by model slug:
  - normal provider slugs use pi
  - `claude/...` uses Claude Code
  - `codex/...` or `openai-pro/...` uses Codex CLI
  - `ollama/...` uses Ollama

Convenience slugs:

```text
claude/sonnet
claude/opus
claude/haiku
codex/pro-latest
openai-pro/latest
ollama/<local-model-name>
```

Anthropic provider slugs such as `anthropic/claude-sonnet-4-5` use Claude Code automatically when Claude Code is installed and `anthropicRunner` is `auto`; otherwise they use pi.

## Presets

Preset files live in:

- `~/.pi/agent/fusion-presets/<name>.yaml`
- `.pi/fusion-presets/<name>.yaml` for trusted projects

Example:

```yaml
panelSize: 3
models:
  - model: claude/sonnet
    thinking: high
  - model: codex/pro-latest
    thinking: medium
  - model: google/gemini-3-flash-preview
    thinking: high
judgeModel:
  model: claude/opus
  thinking: high
synthesizerModel:
  model: claude/sonnet
  thinking: high
```

See `examples/fusion-presets/deep-research.yaml`.

YAML preset parsing intentionally avoids an npm dependency: pi-fusion shells out to Ruby's standard Psych YAML parser when parsing `.yaml` files. JSON-formatted preset content also works because JSON is a YAML subset.

## Configuration

Create either:

- `~/.pi/agent/fusion.json` for global defaults
- `.pi/fusion.json` for trusted project-local defaults

Start from `config.json.example`.

Important defaults:

- `confirmBeforeRun: true` asks before spawning child agents in TUI mode.
- `startupUi: false` keeps startup quiet for public installs. Use `/fusion-preset` when you want the selector.
- default panel/judge tools are read-only plus web tools. Add `bash` explicitly if you want child agents to run shell commands.

Environment overrides:

```text
PI_FUSION_MODELS
PI_FUSION_PANEL_SIZE / PI_FUSION_DEFAULT_PANEL_SIZE
PI_FUSION_JUDGE_MODEL
PI_FUSION_SYNTHESIZER_MODEL
PI_FUSION_TOOLS
PI_FUSION_JUDGE_TOOLS
PI_FUSION_SYNTHESIS_TOOLS
PI_FUSION_MAX_CONCURRENCY
PI_FUSION_TIMEOUT_MS
PI_FUSION_CONFIRM_BEFORE_RUN=0   # disable confirmation
PI_FUSION_AUTO_APPROVE=1         # disable confirmation alias
PI_FUSION_STARTUP_UI=1           # enable startup preset UI
PI_FUSION_NO_STARTUP_UI=1        # force-disable startup UI
PI_FUSION_BLOCKED_DOMAINS
PI_FUSION_CHILD_EXTENSIONS
PI_FUSION_CHILD_RUNNER
PI_FUSION_ANTHROPIC_RUNNER
PI_FUSION_CLAUDE_COMMAND
PI_FUSION_CLAUDE_PERMISSION_MODE
PI_FUSION_CODEX_COMMAND
PI_FUSION_CODEX_PRO_MODEL
PI_FUSION_OLLAMA_COMMAND
PI_FUSION_THINKING
```

## Web search

pi-fusion uses whatever web tools are already loaded in pi. It recognizes:

```text
web_search, websearch, web_fetch, fetch_content, get_search_content, code_search
```

Install pi web access separately if needed:

```bash
pi install npm:pi-web-access
```

Then run:

```text
/fusion-web
```

Claude Code children map web tools to Claude Code `WebSearch`/`WebFetch`. Child pi agents only receive web tools that are child-reachable; temporary `pi -e` web extensions are forwarded when possible.

## Costs, privacy, and security

Fusion runs can be expensive. One `/fusion` call may spawn multiple panel agents, a judge, and a synthesizer. These children inherit your environment and configured auth. In TUI mode, pi-fusion asks before running by default.

Artifacts are written under the current session artifact directory when possible, otherwise under `/tmp/pi-fusion`. They include prompts, child session files, raw outputs, judge analysis, and final answer. Treat them as potentially sensitive.

Default tools are read-only plus web tools. If you add `bash`, child agents can execute shell commands in the target working directory. Review presets/config before running untrusted prompts.

## Development

```bash
npm install
npm run typecheck
npm run pack:check
npm run smoke
npm run smoke:web
```

Smoke checks load the extension with startup UI disabled.

## License

MIT
