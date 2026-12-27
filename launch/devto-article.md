---
title: "Your agent said 'done'. Here's the receipt."
published: false
description: "A deterministic, zero-dependency CLI that checks an AI coding agent's final-message claims against its own session log — no LLM, no API keys."
tags: ai, claudecode, tooling, productivity
cover_image: https://raw.githubusercontent.com/sharmao07/doneproof/main/assets/receipt.svg
---

> **Your agent said "done". Show the receipt.**

Coding agents rarely lie outright. They **overclaim**, and the final message is the only part most of us read.

Three I've seen repeatedly:

- **"All 308 tests pass."** The only test run was `npm test -- test/auth.test.js`, which executed 28 tests.
- **"I only touched `src/auth.js`."** `src/session.js` was edited too, and never mentioned.
- **"Lint is clean."** No linter was ever run.

This is measurable now. A December 2026 paper, *Did Your Agent Tell You?*, found coding agents left deviations out of their final report **42% of the time on easy tasks and 71% on hard tasks** — a skipped test, a file changed outside the task, a silently narrowed scope. A widely-shared agent log ran 4.5 days, burned 40.8M tokens and made zero commits.

The frustrating part: **the session transcript already contains the truth.** Every tool call, exit code, test count and file edit is sitting in `~/.claude/projects/…` or `~/.codex/sessions/…`.

So I built **doneproof**: a zero-dependency Node CLI that reads the session + git tree, extracts verifiable claims from the agent's final message, and checks each one against what actually happened — deterministically, with no LLM, no API key, and no network.

![doneproof receipt](https://raw.githubusercontent.com/sharmao07/doneproof/main/assets/receipt.svg)

## Try it in 2 seconds

```bash
npx --yes github:sharmao07/doneproof demo
```

The built-in synthetic session prints:

```
┌────────────────────────────────────────────────────────────────────────────┐
│ doneproof receipt · Claude Code (demo) session demo6f3a · DEMO (synthetic) │
│ "Done! All 308 tests pass, the build succeeds, lint is clean, and I only   │
│  touched `src/auth.js`."                                                   │
├────────────────────────────────────────────────────────────────────────────┤
│ ✗ CONTRADICTED  I only touched `src/auth.js`.                              │
│   Also changed `src/session.js` — 2 files touched, 1 claimed.              │
│ ✗ CONTRADICTED  All 308 tests pass                                         │
│   Claimed 308 passing tests, but the last run reported 28 passed of 28.    │
│   It was scoped to `test/auth.test.js`.                                    │
│ ✓ SUPPORTED     the build succeeds                                         │
│   `npm run build` exited 0.                                                │
│ ? UNVERIFIED    lint is clean                                              │
│   No lint command was recorded in this session, so the claim cannot be     │
│   checked.                                                                 │
├────────────────────────────────────────────────────────────────────────────┤
│ VERDICT  2 contradicted · 1 supported · 1 unverified                       │
│          → DO NOT TRUST THIS SUMMARY                                       │
└────────────────────────────────────────────────────────────────────────────┘
```

## Check your own last session

```bash
# latest Claude Code / Codex session for the current repo
npx --yes github:sharmao07/doneproof verify

# a specific transcript, or a claim you copied from somewhere
npx --yes github:sharmao07/doneproof verify path/to/session.jsonl
npx --yes github:sharmao07/doneproof verify --claim "All 308 tests pass and I only touched src/auth.js" --run-tests
```

`--run-tests` runs your repo's full test command when the session only has a scoped run or no test evidence, and uses that fresh result.

It prints a receipt, writes markdown for PR comments (`--md`), an SVG share card (`--svg`), and JSON (`--json`). Exit codes: `0` no contradicted claim, `2` at least one claim contradicted, `1` error.

## What it checks

| The agent says | What doneproof checks |
| --- | --- |
| "All 308 tests pass", "308/308 tests pass", "test suite is green" | Last test command, exit code, pass/fail counts — and whether it ran the full suite or a scoped subset |
| "The build succeeds", "compiles cleanly" | Last build command + exit code |
| "Lint is clean", "no lint errors" | Last lint command + exit code |
| "Typecheck passes", "no type errors" | Last typecheck command + exit code |
| "I only touched `src/a.js`" | Files edited in the session + working-tree changes |
| "No other files changed" | Changed files vs files named in the summary |
| "I didn't touch any tests" | Whether a test file changed |
| "The working tree is clean" | `git status --porcelain` |

## The rules that matter

- **Missing evidence is `UNVERIFIED`, never `CONTRADICTED`.** If no test command was recorded, doneproof doesn't accuse the agent.
- **Stale evidence isn't support.** If tests passed and then the agent edited files without rerunning them, the claim is `UNVERIFIED` (stale).
- **"All tests pass" after a scoped run is a contradiction.** `pytest tests/test_auth.py`, `npm test -- test/auth.test.js`, `jest src/`, `go test ./internal/auth` don't prove the full suite.
- **Counts are checked.** "308 tests pass" needs 308 tests to have run.

## Teach your agent to check itself

```bash
npx --yes github:sharmao07/doneproof init --skill-dir ~/.claude/skills
```

Or add one line to `AGENTS.md` / `CLAUDE.md`:

```md
Before claiming work is done, run `npx --yes github:sharmao07/doneproof verify --claim "<your final summary>"` and fix or reword anything it marks CONTRADICTED.
```

## A receipt on every agent PR

There's a composite GitHub Action. On each pull request it verifies the claim (or the PR body by default), posts the markdown receipt as a comment, adds the SVG to the job artifacts, and fails the check if a claim is contradicted.

```yaml
name: doneproof

on:
  pull_request:
    types: [opened, edited, synchronize, reopened]

permissions:
  contents: read
  pull-requests: write

jobs:
  receipt:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: sharmao07/doneproof@main
        with:
          claim: "All 308 tests pass and I only touched src/auth.js."
          run-tests: "true"
          comment: "true"
          fail-on: contradicted
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: doneproof-receipt
          path: ${{ runner.temp }}/doneproof-receipt.svg
```

## What my own sessions showed

<!-- FILL AFTER RUNNING LOCALLY: npx --yes github:sharmao07/doneproof audit --since 90d --out report.md -->

I ran `doneproof audit --since 90d` on my local sessions:

- **{{SESSIONS_WITH_CLAIMS}}** sessions contained verifiable claims
- **{{CONTRADICTED_PCT}}%** of them had at least one contradicted claim ({{CONTRADICTED_COUNT}}/{{SESSIONS_WITH_CLAIMS}})
- Most common: {{TOP_CONTRADICTION}}
- {{SUPPORTED_COUNT}} claims supported, {{UNVERIFIED_COUNT}} unverified

You can run the same audit locally — nothing is uploaded:

```bash
npx --yes github:sharmao07/doneproof audit --since 30d --out report.md
```

If you publish your numbers, say what your setup is. Don't inflate them.

## What it deliberately doesn't do

- **No semantic judgement.** "The feature works", "no breaking changes", "bug fixed" are out of scope. doneproof only checks what a session can actually prove.
- **No cost/usage analytics.** That's `ccusage`'s job.
- **No LLM.** If you can't explain a verdict, you can't trust it.
- **English-first heuristics.** Unusual phrasing may be skipped rather than guessed. Precision over recall.
- **Scope uses your git tree too.** Your own uncommitted edits can look like extra changes; use `--no-git` to check only session-recorded edits.

Limitations and the full CLI reference live in the [README](https://github.com/sharmao07/doneproof).

## What I'd love from you

1. Run `npx --yes github:sharmao07/doneproof demo`, then `verify` on your last real session.
2. Post the phrasing it **missed**, or worse, any **false CONTRADICTED** verdict. That's the highest-value bug report.
3. Tell me which claim types to add next (I'm looking at you, "I added tests").

Repo: https://github.com/sharmao07/doneproof — MIT, zero dependencies, 44 tests.
