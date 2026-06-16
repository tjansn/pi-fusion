# Changelog

## Unreleased

## 0.1.0

Initial public GitHub-installable release candidate.

- Fusion panel tool and `/fusion` command.
- Make `presetName` functional: named presets resolve and override explicit model arguments.
- Add `/fusion-mode manual|force` and `/fusion-preset <name> force` deterministic routing for normal text prompts.
- Show selected preset status as `fusion:<preset> <mode>`.
- Preset wizard and YAML preset loading.
- pi, Claude Code, Codex CLI, and Ollama child runners.
- Live run telemetry in TUI: stage status, numbered model display, runner harness, per-subagent tokens/costs where exposed by the child CLI, elapsed time, artifacts, and web-search availability.
- `/fusion-web` and `/fusion-models` diagnostics.
- Read-only default child tools plus optional web tools.
- TUI confirmation before expensive runs by default.
