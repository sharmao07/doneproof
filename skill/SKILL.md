---
name: doneproof
description: Verify your final "done" summary against the session's own evidence before sending it. Use right before claiming tests pass, the build passes, lint is clean, or that only certain files changed.
---

# doneproof — never send an unverified "done"

Your final message is the user's whole view of the work. Agents routinely overclaim in it:
a scoped test run becomes "all tests pass", a lint command that was never run becomes "lint is
clean", an extra file edit goes unmentioned. `doneproof` extracts every verifiable claim from
your final summary and checks it against the commands, exit codes and file edits recorded in
this session.

## Rule

**If `doneproof` reports a CONTRADICTED claim, do not send the summary as written.** Either:

1. Run the missing check (for example the full test suite instead of a scoped file), **or**
2. Rewrite the claim so it matches the evidence exactly ("the 28 tests in `test/auth.test.js` pass").

An UNVERIFIED claim means the session holds no evidence either way. Do not present it as proven:
run the check or say it was not run.

## When to use

- Right before your final message after any code change.
- Before saying "done", "fixed", "all tests pass", "build succeeds", "lint is clean", "only changed X".
- After a long session where you ran commands early and edited files later.

## How

1. Draft your final message.
2. Run doneproof against it:

   ```bash
   npx --yes doneproof verify --claim "<your full final message>"
   ```

   If doneproof is already installed locally, use `node <path-to-repo>/bin/doneproof.js verify --claim "..."`.
   Add `--run-tests` when you want doneproof to execute the repository's full test command to
   settle a test claim you only checked with a subset.

3. Read the receipt and the exit code:

   | Exit code | Meaning | What you do |
   | --- | --- | --- |
   | `0` | No contradicted claim | Send the summary (mention anything UNVERIFIED honestly) |
   | `2` | At least one claim is CONTRADICTED | Run the missing check or correct the wording, then verify again |
   | `1` | Usage / input error | Fix the command |

4. Only after exit code `0` (or after every contradiction is resolved), send your final message.
   If you changed the wording, re-run step 2 with the corrected text.

## What counts as a verifiable claim

- Tests: "all tests pass", "308/308 tests pass", "the test suite is green" — checked against the
  last test command, its exit code, its pass/fail counts, and whether it was scoped to a subset.
- Build: "the build succeeds", "compiles cleanly".
- Lint: "lint is clean", "no lint errors".
- Typecheck: "typecheck passes", "no type errors".
- Scope: "I only touched `src/a.js`", "no other files changed", "I didn't touch any tests".
- Git: "the working tree is clean", "all changes are committed".

## Never

- Never edit or delete session transcripts so a claim looks supported.
- Never report a full suite as passing based on a scoped run.
- Never treat UNVERIFIED as passing — say which check was not run.
