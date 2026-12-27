---
name: Bug report
about: A wrong verdict, a crash, or a transcript that fails to parse
title: "bug: "
labels: bug
---

## What happened

<!-- The claim text and the verdict you got, vs what you expected. -->

## Minimal reproduction

<!--
A claim string or a tiny redacted transcript beats a long description.
E.g. the output of `node bin/doneproof.js verify --claim "..." --json --no-git`
Transcript snippets are welcome — remove secrets and private paths.

```text
paste here
```
-->

## Environment

- doneproof version (`doneproof --version`):
- Node version (`node --version`):
- OS:
- Agent / transcript format (Claude Code, Codex CLI, generic, other):
- Did you pass `--no-git` or `--run-tests`?

## Checklist

- [ ] I checked this is not expected behaviour from the "Verdict rules" table in the README.
- [ ] I removed secrets and private paths from anything pasted above.
