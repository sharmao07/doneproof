## What this changes

<!-- One or two sentences. Link the issue if there is one. -->

## Why

<!-- The real agent message / transcript shape that motivated it. Redact secrets. -->

## Verdict safety

<!-- For new or changed claim rules: what explicit evidence is required before CONTRADICTED?
     Does anything become unverified rather than falsely contradicted? -->

## Checklist

- [ ] `npm test` passes locally
- [ ] New behaviour has tests (claim phrasing, evidence parsing, or CLI)
- [ ] No runtime dependencies added
- [ ] No network calls, LLM calls, or telemetry added
- [ ] Every new verdict includes a clear `detail` naming its evidence
- [ ] If terminal/SVG output changed: before/after screenshot attached
