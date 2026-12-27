# doneproof launch checklist

Everything in this folder is ready to post. Fill in the `{{PLACEHOLDERS}}` from a real local audit before publishing anything — never post invented numbers.

## 1. Publish to npm (5 minutes, needs your login)

The GitHub repo works today via `npx --yes github:sharmao07/doneproof`. Publishing to npm makes `npx doneproof` work (the name is currently unclaimed on npm).

```bash
cd doneproof
npm login                  # opens the browser / OTP prompt
npm publish                # first publish is public by default for a new package
npx doneproof demo         # confirm the registry package runs
```

After it is live:

- Update README quick start commands from `npx --yes github:sharmao07/doneproof` to `npx doneproof` (or `npx --yes doneproof`), including the `audit` footer in `lib/audit.js` and the SKILL.md / AGENTS.md snippets.
- Add the npm version badge: `[![npm](https://img.shields.io/npm/v/doneproof.svg)](https://www.npmjs.com/package/doneproof)` and set the repo homepage to the npm page.
- Cut a release note on GitHub for the npm publish (`gh release create v0.1.2 ...`).

## 2. Produce the launch data (20 minutes, local only)

```bash
npx --yes github:sharmao07/doneproof audit --since 90d --out report.md
```

- Read `report.md` before sharing. It contains only session ids and claim/evidence lines, but redact anything project-specific you don't want public.
- Note: sessions scanned, sessions with claims, % of sessions with a contradicted claim, contradiction rate by claim type, top contradiction category.
- If your local history has zero contradictions, say that honestly ("0 of my N sessions were contradicted — here is the one that was stale") or collect a few public examples from issues of repos that complain about agent overclaims. Do not inflate.

## 3. Record the 20-second demo

```bash
# in a terminal with a large font, dark theme
npx doneproof demo
npx doneproof demo --svg receipt.svg     # open receipt.svg for the share card
```

- Record terminal → GIF (asciinema + agg, or Kap/QuickTime). The demo takes ~2 seconds; loop it.
- Keep `assets/receipt.svg` as the static share image.

## 4. Launch order (one day)

1. **dev.to article** (`launch/devto-article.md`) — the long-form home base, fill placeholders.
2. **Reddit** (`launch/reddit-post.md`) — post the article + a short native post in 2–3 of: r/ClaudeAI, r/ClaudeCode, r/webdev, r/github, r/opensource, r/programming, r/devtools. Read each sub's self-promotion rules first; r/programming and r/webdev often require a text post.
3. **Show HN** (`launch/show-hn.md`) — weekday morning US time. Link the repo, put the demo command in the first line. Reply to every comment.
4. **X thread** (`launch/x-thread.md`) — attach `assets/receipt.svg` + the GIF.
5. Optionally Product Hunt / Lobsters / Hacker Newsletter later in the week.

## 5. After launch

- Pin an issue: "Found a real agent overclaim? Post the claim + verdict (redact private paths)." Those become the second post.
- Watch for false `CONTRADICTED` verdicts — fix them first; they erode trust faster than any missed claim.
- Thank-you / follow-up post: "What 1,000 doneproof receipts caught" once you have data.

## Copy-paste one-liner for replies

```
npx --yes github:sharmao07/doneproof demo
```
