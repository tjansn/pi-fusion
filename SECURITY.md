# Security Policy

pi-fusion is a pi extension. Installing it gives the extension code the same local permissions as the pi process.

## Reporting vulnerabilities

Please open a private security advisory on GitHub once the repository is public, or contact the maintainers directly. Do not disclose active vulnerabilities publicly before maintainers have had time to respond.

## Operational security notes

- Fusion child agents inherit environment variables and configured model credentials.
- Fusion artifacts may contain sensitive prompts, raw model outputs, tool outputs, and child session files.
- Default child tools are read-only plus web tools. Adding `bash`, `write`, or `edit` to panel/judge/synthesis tools increases risk.
- Review presets before running prompts from untrusted sources.
- In TUI mode, `confirmBeforeRun` defaults to `true` to reduce accidental multi-agent spend.

## Recommended hardening

- Use read-only tool lists for research tasks.
- Run pi in a sandbox/container for untrusted repositories or prompts.
- Set `blockedDomains` for sources that must not be accessed during research.
- Clear artifacts when they are no longer needed.
