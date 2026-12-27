# Contributing to doneproof

Thanks for helping make agent "done" messages honest. Bug reports, new claim patterns, transcript adapters, and test-output parsers are all welcome.

## Setup

```bash
git clone https://github.com/sharmao07/doneproof.git
cd doneproof
npm test
node bin/doneproof.js demo
```

- Node **≥ 18**, ESM, **zero runtime dependencies** (please keep it that way; use `node:` built-ins).
- Tests use the built-in `node:test` runner: `npm test`.

## Good first contributions

1. **More test-runner output parsers** — `parseTestOutput` in `lib/evidence.js` understands node:test, Jest, Vitest, Mocha, pytest and Go. Add others (RSpec, PHPUnit, dotnet, Swift Testing, Nx, Turbo) with tests.
2. **More scoped-command rules** — if you know a way a test command narrows scope (`detectTargeted`), add it with a fixture.
3. **New transcript adapters** — Gemini CLI, Cursor, Aider, OpenCode, Devin. Parse into the same session model (`cwd`, `commands`, `edits`, `finalMessage`) and add a test with a realistic fixture.
4. **Claim phrasing you've actually seen** — add a test first showing the message, then teach `lib/claims.js`. Precision matters more than recall: when unsure, don't extract a claim.

## Principles

- **No false accusations.** If evidence is missing, the verdict is `UNVERIFIED`. Never contradict a claim without explicit recorded evidence.
- **No LLM calls, no network, no telemetry.** Deterministic parsing only.
- **Explain every verdict.** `detail` must name the command, exit code, counts or files behind the status.
- **No runtime dependencies.** Dev tooling stays built-in.

## Pull requests

- Keep changes focused; include tests for new behaviour.
- Run `npm test` before opening a PR.
- Describe the real agent message or transcript shape that motivated the change (redact secrets and private paths).
- For UI changes to the terminal or SVG receipt, attach a before/after screenshot.

By contributing you agree your work is released under the [MIT License](./LICENSE).
