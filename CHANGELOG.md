# Changelog

All notable changes to doneproof are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-28

Real-world Codex Desktop / CLI sessions support, validated against actual session logs.

### Added

- Codex `exec` tool support: extracts `tools.exec_command({...})` commands and `tools.apply_patch(patch)` edits from the JS script Codex Desktop/CLI writes, including literal and variable patch arguments.
- Codex `final_answer` phase messages are preferred as the agent's final message (commentary messages are ignored).
- Exit inference when a wrapper exposes no exit code: `Script failed` → failure; parsed test counts with 0 failures / `** TEST SUCCEEDED **` → pass; `** BUILD SUCCEEDED **` / `** BUILD FAILED **` → build result.
- Test runners: `python -m unittest`, `xcodebuild test`, `mvn`/`gradle`/`ant test`.
- Build/typecheck commands: `xcodebuild … build`, `swiftc -typecheck`.
- Output parsers: unittest (`Ran 20 tests … OK`), Xcode (`Executed 12 tests, with 0 failures`).
- Claim phrasings seen in real summaries: `Debug build: passed`, `BUILD SUCCEEDED`, `… now builds`, `2,130 assertions passed, 0 failures`, and verification-log lines like `` `pytest -q` — 20 passed ``.
- Piped commands are parsed by their runner segment (`pytest -q | tail` stays a full-suite run), and unittest `-m` is no longer mistaken for a scoping flag.

### Fixed

- Trailing blank line in the "Agent Honesty Report" when no contradicted claims exist.

## [0.1.0] - 2026-12-28

Initial release.

### Added

- `doneproof demo` — verify a built-in synthetic Claude Code session and print a receipt.
- `doneproof verify [TRANSCRIPT]` — extract verifiable claims from the agent's final message and check each against session evidence:
  - tests pass (with claimed counts, full-suite vs scoped-subset detection, stale-evidence detection),
  - build passes, lint clean, typecheck passes,
  - "only touched X", "no other files changed", "tests untouched", "working tree clean".
- Transcript readers for **Claude Code** session JSONL, **Codex CLI** rollout JSONL (including `apply_patch` edits), and a documented **generic JSONL** format.
- Latest-session discovery for the current repository (`~/.claude/projects`, `~/.codex/sessions`).
- `--run-tests` to execute the repository's test command when the session has no passing full-suite run.
- Receipt renderers: terminal card, GitHub-flavoured markdown, shareable SVG card, JSON.
- `doneproof audit` — local "Agent Honesty Report" across sessions (`--since`, `--dir`, `--out`, `--json`).
- `doneproof list` — recent sessions with date, agent, directory and summary.
- `doneproof init` + bundled `SKILL.md` so agents verify their own summary before sending it.
- Composite GitHub Action (`action.yml`) that posts/updates a receipt comment, writes the step summary, and gates on contradicted claims.
- Zero runtime dependencies, Node ≥ 18, 40 tests.
