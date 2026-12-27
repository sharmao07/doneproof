# X / Twitter thread

Attach `assets/receipt.svg` to tweet 1, the terminal GIF to tweet 2.

**1/**
Your coding agent said "done".

I built a tool that prints the receipt.

"All 308 tests pass" → the only run executed 28 tests, scoped to one file.
"I only touched src/auth.js" → src/session.js was edited too.

`npx --yes github:sharmao07/doneproof demo`

![receipt]

**2/**
It reads the session log that's already on your disk (Claude Code, Codex CLI) and checks each claim against what actually happened:

→ tests / build / lint / typecheck + exit codes
→ pass/fail counts
→ full suite vs scoped subset
→ tests run before later edits
→ file scope vs session edits + git status

**3/**
Verdicts are deterministic. No LLM, no API key, nothing leaves your machine.

✓ SUPPORTED
✗ CONTRADICTED (with the exact evidence)
? UNVERIFIED (no evidence either way — never an accusation)

**4/**
Check your own last session:

```
npx --yes github:sharmao07/doneproof verify
```

Or audit everything locally:

```
npx --yes github:sharmao07/doneproof audit --since 30d --out report.md
```

**5/**
It also ships:

- a SKILL.md so the agent checks itself BEFORE saying done
- a GitHub Action that comments the receipt on every agent PR and fails on contradicted claims
- SVG share card: `verify --svg receipt.svg`

**6/**
What it doesn't do: judge "the feature works". Only checks what a session can prove. English-first heuristics; missing evidence = UNVERIFIED.

If it misses a phrasing or (worse) gives a false CONTRADICTED, tell me — that's the bug class I care about most.

MIT · zero deps · 44 tests

https://github.com/sharmao07/doneproof
