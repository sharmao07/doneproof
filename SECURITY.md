# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | ✅ |

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Use GitHub's private vulnerability reporting: go to the **Security** tab of this repository and click **Report a vulnerability**.

Include:

- what the issue is and where (file / function / CLI flag),
- how to reproduce it (a minimal transcript or claim text is ideal — redact secrets and private paths),
- the impact you believe it has.

You can expect an initial response within a few days and credit in the release notes once a fix ships.

## Threat model notes

doneproof reads local session transcripts, claims you give it, and your git working tree. It has **no runtime dependencies**, makes **no network requests**, and sends no telemetry.

Things that matter for security:

- **`--run-tests` executes your repository's test command** (`npm test`, `pytest -q`, `go test ./...`, `cargo test`). Only enable it on repositories whose test setup you trust — test scripts are arbitrary code. In the GitHub Action, `run-tests: true` runs PR code, so combine it with normal pull-request approval rules.
- **Terminal output is treated as data.** Claims are sanitised for display, and the SVG receipt XML-escapes all text. If you find a way to smuggle raw terminal escape sequences or markup through a transcript into a receipt, report it.
- **Transcripts are untrusted input.** Files you pass to `verify` can be written by an agent. Parsing must never execute anything from them.
- **PR comments from untrusted claims.** In the Action, an attacker-controlled PR body is rendered into a markdown comment. doneproof escapes pipes/newlines and wraps claims in a blockquote; if you find an injection (mentions, HTML, link tricks) that could ping teams or mislead reviewers, report it.
