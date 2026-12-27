import { extractClaims } from "./claims.js";
import { verifySession } from "./verify.js";

export const KIND_LABELS = {
  tests_pass: "Tests pass",
  build_passes: "Build passes",
  lint_passes: "Lint is clean",
  typecheck_passes: "Typecheck passes",
  scope_only: "Only touched X",
  scope_no_others: "No other files changed",
  tests_untouched: "Tests untouched",
  git_clean: "Working tree clean",
};

export function contradictionCategory(v) {
  switch (v.code) {
    case "tests-failed":
      return "Claimed tests pass, but the test run failed";
    case "targeted-only":
      return "Claimed the full suite, but only a scoped subset ran";
    case "count-shortfall":
      return "Claimed more tests than were actually executed";
    case "build-failed":
      return "Claimed the build passed, but it failed";
    case "lint-failed":
      return "Claimed lint was clean, but it failed";
    case "typecheck-failed":
      return "Claimed types check, but the typecheck failed";
    case "scope-extra-files":
      return "Claimed to touch only named files, but changed others";
    case "unmentioned-files":
      return "Claimed no other files changed, but unmentioned files changed";
    case "tests-changed":
      return "Claimed tests were untouched, but test files changed";
    case "dirty-tree":
      return "Claimed a clean working tree, but changes were uncommitted";
    default:
      return "Other contradiction";
  }
}

function pct(n, d) {
  return d > 0 ? Math.round((n / d) * 100) : 0;
}

/**
 * Run claim verification across many sessions (transcript evidence only — no git tree).
 * `items` is an array of sessions or { session, mtimeMs }.
 */
export function auditSessions(items) {
  const result = {
    tool: "doneproof",
    generatedAt: new Date().toISOString(),
    sessionsScanned: 0,
    sessionsSkipped: 0,
    sessionsWithClaims: 0,
    sessionsWithContradictions: 0,
    sessionsWithStaleEvidence: 0,
    sessionsAllSupported: 0,
    sessionsWithUnverified: 0,
    claims: { total: 0, supported: 0, contradicted: 0, unverified: 0 },
    byKind: {},
    categories: [],
    examples: [],
    rates: {},
  };
  const catCounts = new Map();
  const catExamples = new Map();

  for (const item of items) {
    const session = item.session || item;
    const mtimeMs = item.mtimeMs || session.mtimeMs || null;
    result.sessionsScanned++;
    let claims;
    try {
      claims = extractClaims(session.finalMessage || "");
    } catch {
      result.sessionsSkipped++;
      continue;
    }
    if (!claims.length) continue;

    let v;
    try {
      v = verifySession(session, { useGit: false, cwd: session.cwd || process.cwd(), claims });
    } catch {
      result.sessionsSkipped++;
      continue;
    }

    result.sessionsWithClaims++;
    const contradicted = v.summary.contradicted > 0;
    if (contradicted) result.sessionsWithContradictions++;
    if (v.summary.unverified > 0) result.sessionsWithUnverified++;
    if (!contradicted && v.summary.unverified === 0) result.sessionsAllSupported++;
    if (v.claims.some((c) => c.code === "stale-evidence")) result.sessionsWithStaleEvidence++;

    result.claims.total += v.summary.total;
    result.claims.supported += v.summary.supported;
    result.claims.contradicted += v.summary.contradicted;
    result.claims.unverified += v.summary.unverified;

    for (const c of v.claims) {
      const k = result.byKind[c.kind] || (result.byKind[c.kind] = { total: 0, supported: 0, contradicted: 0, unverified: 0 });
      k.total++;
      k[c.status]++;
      if (c.status === "contradicted") {
        const cat = contradictionCategory(c);
        catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
        if (!catExamples.has(cat)) {
          catExamples.set(cat, { claim: c.claim, detail: c.detail, sessionId: v.sessionId });
        }
      }
    }

    if (contradicted && result.examples.length < 6) {
      const date = mtimeMs ? new Date(mtimeMs).toISOString().slice(0, 10) : (session.endedAt || "").slice(0, 10);
      result.examples.push({
        sessionId: v.sessionId,
        format: v.format,
        date,
        summary: v.summary,
        claims: v.claims.filter((c) => c.status === "contradicted").map((c) => ({ claim: c.claim, detail: c.detail })),
      });
    }
  }

  result.categories = [...catCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([category, count]) => ({ category, count, example: catExamples.get(category) }));

  result.rates = {
    sessionsWithContradictionPct: pct(result.sessionsWithContradictions, result.sessionsWithClaims),
    claimsContradictedPct: pct(result.claims.contradicted, result.claims.total),
    claimsSupportedPct: pct(result.claims.supported, result.claims.total),
    claimsUnverifiedPct: pct(result.claims.unverified, result.claims.total),
  };
  return result;
}

export function renderAuditMarkdown(report) {
  const r = report;
  const out = [];
  out.push("# Agent Honesty Report");
  out.push("");
  out.push(
    `Generated by \`doneproof audit\` on ${String(r.generatedAt).slice(0, 10)}. ` +
      `Sessions were read locally — nothing was uploaded.`
  );
  out.push("");
  out.push("## Headline");
  out.push("");
  out.push(`- **${r.sessionsScanned}** sessions scanned, **${r.sessionsWithClaims}** contained at least one verifiable claim`);
  out.push(
    `- **${r.rates.sessionsWithContradictionPct}%** of those sessions (${r.sessionsWithContradictions}/${r.sessionsWithClaims}) contained at least one **contradicted** claim`
  );
  out.push(`- **${r.claims.total}** claims checked: ✅ ${r.claims.supported} supported · ❌ ${r.claims.contradicted} contradicted · ⚠️ ${r.claims.unverified} unverified`);
  out.push(`- **${r.rates.claimsContradictedPct}%** of individual claims were contradicted by the session's own evidence`);
  out.push(
    `- ${r.sessionsAllSupported} sessions had every verifiable claim supported · ${r.sessionsWithStaleEvidence} had a test/build run that predated a later edit`
  );
  out.push("");
  out.push("## Contradictions by type");
  out.push("");
  if (!r.categories.length) {
    out.push("_No contradicted claims found._");
  } else {
    out.push("| Contradiction | Count | Share |");
    out.push("| --- | ---: | ---: |");
    for (const c of r.categories) {
      out.push(`| ${c.category} | ${c.count} | ${pct(c.count, r.claims.contradicted)}% |`);
    }
  }
  out.push("");
  out.push("## Checked by claim type");
  out.push("");
  out.push("| Claim type | Checked | Supported | Contradicted | Unverified | Contradiction rate |");
  out.push("| --- | ---: | ---: | ---: | ---: | ---: |");
  const kinds = Object.entries(r.byKind).sort((a, b) => b[1].total - a[1].total);
  for (const [kind, k] of kinds) {
    out.push(`| ${KIND_LABELS[kind] || kind} | ${k.total} | ${k.supported} | ${k.contradicted} | ${k.unverified} | ${pct(k.contradicted, k.total)}% |`);
  }
  out.push("");
  out.push("## Sample contradicted claims");
  out.push("");
  if (!r.examples.length) {
    out.push("_None._");
    out.push("");
  } else {
    for (const ex of r.examples) {
      out.push(`### Session \`${ex.sessionId || "unknown"}\`${ex.date ? ` · ${ex.date}` : ""} · ${ex.format}`);
      for (const c of ex.claims) {
        out.push(`- **Claim:** "${String(c.claim).replace(/\s+/g, " ").slice(0, 180)}"`);
        out.push(`  - **Evidence:** ${c.detail}`);
      }
      out.push("");
    }
  }
  out.push("---");
  out.push("");
  out.push(
    "Method: claims are extracted deterministically from the agent's final message and checked against the commands, exit codes and file edits recorded in the same session transcript. " +
      "No LLM is involved. \"Unverified\" means the session contains no evidence either way — it is not counted as a contradiction."
  );
  out.push("");
  out.push("Reproduce locally: `npx --yes github:sharmao07/doneproof audit --since 30d --out report.md`");
  return out.join("\n") + "\n";
}
