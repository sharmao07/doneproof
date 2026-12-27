# Show HN draft

**Title:** Show HN: Doneproof – check an agent's "done" claims against its own session log

**URL:** https://github.com/sharmao07/doneproof

**First comment:**

Hi HN — I kept noticing the same failure in my own coding-agent sessions: nothing dramatic, just small overclaims in the final message. "All tests pass" after a run of `npm test -- test/auth.test.js`. "Lint is clean" when no linter ran. "I only touched src/auth.js" with a second file quietly edited. The session transcript had the real story the whole time, so I wrote a small tool that reads it.

`doneproof` parses Claude Code / Codex CLI session JSONL (and a tiny generic format), pulls verifiable claims out of the agent's final message, and checks each one against what the session actually recorded: commands, exit codes, pass/fail counts, whether a test run was the full suite or a scoped subset, whether tests ran before later edits, and which files were edited (plus `git status`). Every verdict comes with the evidence line.

```
npx --yes github:sharmao07/doneproof demo
```

Design choices worth calling out:

- **No LLM in the checker.** Plain pattern matching and output parsing. If you can't explain a verdict, you can't trust it.
- **Missing evidence is UNVERIFIED, never CONTRADICTED.** A run whose tests happened before the agent's last edit is UNVERIFIED (stale), not SUPPORTED.
- **Works retroactively.** No new agent wrapper — if the session is on disk, you can check it now. There's also a `--claim` mode with no transcript and an `audit` command that makes an "Agent Honesty Report" over your local sessions.
- **It's a receipt, not a gatekeeper.** 0 runtime deps, Node ≥ 18, no network.

Limitations I know about: English-first heuristics (unusual phrasing is skipped, not guessed), scope checks include your own uncommitted git changes unless `--no-git`, and it can't judge semantic claims like "the feature works".

I'd love feedback on two things: real agent phrasings it misses, and any false CONTRADICTED verdicts (those are the worst bug class). Repo: https://github.com/sharmao07/doneproof
