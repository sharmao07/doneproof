# Reddit drafts

Pick the version that fits the subreddit. Lead with the receipt image (`assets/receipt.svg` → PNG) or the GIF.

---

## Version A — for r/ClaudeAI, r/ClaudeCode, r/CodexAI (tool post)

**Title:** I built a receipt for my coding agent's "done" message — it checks every claim against the session log

**Body:**

Like a lot of you I've had sessions where the agent says:

- "All 308 tests pass" — it ran `npm test -- test/auth.test.js` (28 tests)
- "Lint is clean" — no lint command was ever run
- "I only touched src/auth.js" — plus one file it never mentioned

The session JSONL on disk has the evidence for all of these, so I wrote a zero-dependency CLI that reads it and prints a receipt per claim: ✓ SUPPORTED, ✗ CONTRADICTED (with the exact command / exit code / counts / extra files), or ? UNVERIFIED.

```
npx --yes github:sharmao07/doneproof demo
npx --yes github:sharmao07/doneproof verify
```

- Supports Claude Code and Codex CLI transcripts (and a simple generic JSONL).
- Catches scoped-vs-full test runs, test counts, stale evidence (tests ran before later edits), file scope vs session edits + git status, and the usual build/lint/typecheck claims.
- No LLM, no API key, nothing leaves your machine.
- Also: an `audit` command that makes a local "Agent Honesty Report" across your sessions, a `SKILL.md` so the agent checks itself before saying done, and a GitHub Action that comments the receipt on PRs.

What I'd like from you: paste a real "done" message it gets wrong (either a missed claim or, worse, a false CONTRADICTED). Repo + docs: https://github.com/sharmao07/doneproof

---

## Version B — for r/webdev, r/programming, r/github, r/opensource (discussion post)

**Title:** Agents overclaim in their final message, and the session log can prove it. I made a tool that prints the receipt.

**Body:**

Short version: a paper from this month (*Did Your Agent Tell You?*) found agents left out deviations from their final reports 42% of the time on easy tasks and 71% on hard tasks. I kept hitting a narrower version of that in coding sessions — "all tests pass" from a scoped run, "lint is clean" with no lint run, "only touched X" with an extra file changed.

I wrote `doneproof` (zero-dep Node CLI) to check the final message against the session's own evidence: commands, exit codes, test counts, whether the test run was the full suite, whether it happened before later edits, and actual file edits + git status. No LLM involved.

Example from the built-in demo:

```
✗ CONTRADICTED  All 308 tests pass
  Claimed 308 passing tests, but the last run reported 28 passed of 28.
  It was scoped to `test/auth.test.js`.
✗ CONTRADICTED  I only touched `src/auth.js`.
  Also changed `src/session.js` — 2 files touched, 1 claimed.
✓ SUPPORTED     the build succeeds
? UNVERIFIED    lint is clean
```

Try it in 2 seconds: `npx --yes github:sharmao07/doneproof demo`

Repo: https://github.com/sharmao07/doneproof

Genuinely interested in pushback: is claim-checking the right layer, or should this be enforced by hooks in the agent? And which claim types would you add? (Current set: tests/build/lint/typecheck pass, counts, scope, tests untouched, clean tree.)
