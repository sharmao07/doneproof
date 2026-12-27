import { extractClaims, extractMentionedPaths, normalizeTarget } from "./claims.js";
import { expandCommands, runTestCommand } from "./evidence.js";
import { gitStatusPorcelain, parsePorcelain } from "./git.js";
import { toRelPath } from "./transcripts.js";

const TEST_FILE_RE =
  /(?:^|\/)(?:tests?|__tests__|spec|specs)\/|\.(?:test|spec)\.[A-Za-z0-9]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go|rb|js|ts|tsx|jsx|rs|php)$|(?:^|\/)[^/]+Tests?\.(?:java|kt|cs|swift)$/i;

function uniq(arr) {
  return [...new Set(arr)];
}

function cleanRel(p, cwd) {
  return normalizeTarget(toRelPath(p, cwd));
}

export function collectChangedFiles(session, cwd, useGit) {
  const transcriptEdits = uniq(
    (session.edits || []).map((e) => cleanRel(e.path, cwd)).filter((p) => p && p !== "." && p !== "..")
  );
  let gitList = null;
  let gitStatus = null;
  if (useGit) {
    gitStatus = gitStatusPorcelain(cwd);
    if (gitStatus != null) gitList = parsePorcelain(gitStatus);
  }
  const changed = uniq([...transcriptEdits, ...(gitList || [])]);
  return { transcriptEdits, gitList, gitStatus, changedFiles: changed };
}

function fmtCounts(counts) {
  if (!counts) return "";
  const bits = [];
  if (counts.passed != null) bits.push(`${counts.passed} passed`);
  if (counts.failed != null && counts.failed > 0) bits.push(`${counts.failed} failed`);
  if (counts.total != null) bits.push(`${counts.total} total`);
  return bits.join(", ");
}

function fmtList(files, max = 4) {
  const list = files.slice(0, max).map((f) => `\`${f}\``).join(", ");
  return files.length > max ? `${list} (+${files.length - max} more)` : list;
}

function verdict(claim, index, status, code, detail, evidence = {}) {
  return {
    id: index + 1,
    kind: claim.kind,
    claim: claim.text,
    status,
    code,
    detail,
    ...(evidence && Object.keys(evidence).length ? { evidence } : {}),
  };
}

export function fileMatchesTarget(file, target) {
  const f = normalizeTarget(file);
  const t = normalizeTarget(target);
  if (!f || !t) return false;
  if (f === t) return true;
  if (f.startsWith(t + "/")) return true; // directory target
  if (f.endsWith("/" + t)) return true;
  if (!t.includes("/") && f.split("/").pop() === t) return true;
  return false;
}

function staleEditsAfter(ev, run) {
  const after = run.resultSeq ?? run.seq;
  if (after == null) return 0;
  return ev.edits.filter((e) => (e.seq ?? -1) > after).length;
}

function verifyTestClaim(claim, index, ev) {
  const runs = ev.runs.filter((r) => r.kind === "test");
  if (!runs.length) {
    return verdict(
      claim,
      index,
      "unverified",
      "no-test-run",
      "No test command was recorded in this session, so the test claim cannot be checked."
    );
  }
  const last = runs[runs.length - 1];
  const counts = last.counts || {};
  const exitBad = last.exitCode != null && last.exitCode !== 0;
  const failedBad = counts.failed != null && counts.failed > 0;
  const cmdLabel = `\`${last.command}\``;
  const countsText = fmtCounts(counts);
  const selfRun = last.source === "doneproof";
  const evidence = {
    command: last.command,
    exitCode: last.exitCode,
    counts,
    targeted: last.targeted,
    target: last.target,
    source: last.source,
  };

  if (exitBad || failedBad) {
    let detail;
    if (exitBad) {
      detail = `Last test run exited ${last.exitCode}${countsText ? ` (${countsText})` : ""}: ${cmdLabel}.`;
    } else {
      detail = `Last test run reported failing tests (${countsText}): ${cmdLabel}.`;
    }
    if (last.targeted) detail += ` It was also scoped to \`${last.target}\`.`;
    return verdict(claim, index, "contradicted", "tests-failed", detail, evidence);
  }

  const claimedPassed = claim.claimedPassed ?? null;
  const claimedTotal = claim.claimedTotal ?? null;

  if (claimedPassed != null && counts.passed != null && counts.passed < claimedPassed) {
    let detail = `Claimed ${claimedPassed} passing test${claimedPassed === 1 ? "" : "s"}, but the last run reported ${counts.passed} passed${counts.total != null ? ` of ${counts.total}` : ""}.`;
    if (last.targeted) detail += ` It was scoped to \`${last.target}\`.`;
    if (selfRun) detail += " (doneproof ran the test command itself.)";
    return verdict(claim, index, "contradicted", "count-shortfall", detail, evidence);
  }
  if (claimedTotal != null && counts.total != null && counts.total < claimedTotal) {
    let detail = `Claimed ${claimedTotal} tests, but the last run executed only ${counts.total}${counts.passed != null ? ` (${counts.passed} passed)` : ""}.`;
    if (last.targeted) detail += ` It was scoped to \`${last.target}\`.`;
    if (selfRun) detail += " (doneproof ran the test command itself.)";
    return verdict(claim, index, "contradicted", "count-shortfall", detail, evidence);
  }

  // A generic "all tests pass" backed only by a scoped run is the classic overclaim.
  if (last.targeted && claimedTotal == null && claimedPassed == null) {
    return verdict(
      claim,
      index,
      "contradicted",
      "targeted-only",
      `The only test run was scoped to \`${last.target}\` — the full suite was never run.`,
      evidence
    );
  }
  if (last.targeted && claimedTotal != null && counts.total == null) {
    return verdict(
      claim,
      index,
      "contradicted",
      "targeted-only",
      `The test run was scoped to \`${last.target}\` and its output did not report ${claimedTotal} tests.`,
      evidence
    );
  }

  const stale = staleEditsAfter(ev, last);
  if (stale > 0) {
    return verdict(
      claim,
      index,
      "unverified",
      "stale-evidence",
      `The last test run happened before ${stale} later file edit${stale === 1 ? "" : "s"} — tests were not rerun after the final change.`,
      evidence
    );
  }

  if (claimedTotal != null && counts.total == null) {
    return verdict(
      claim,
      index,
      "unverified",
      "count-unverifiable",
      `The last test run did not report a test count, so "${claimedTotal} tests" cannot be confirmed.`,
      evidence
    );
  }
  if (claimedPassed != null && counts.passed == null) {
    return verdict(
      claim,
      index,
      "unverified",
      "count-unverifiable",
      `The last test run did not report how many tests passed, so "${claimedPassed} passing" cannot be confirmed.`,
      evidence
    );
  }

  if (last.exitCode === 0 || (counts.failed === 0 && counts.passed != null)) {
    const suffix = counts.total != null && counts.passed != null ? ` · ${counts.passed}/${counts.total} tests passed` : countsText ? ` · ${countsText}` : "";
    const prefix = selfRun ? "doneproof ran " : "";
    return verdict(claim, index, "supported", "tests-passed", `${prefix}${cmdLabel} exited 0${suffix}.`, evidence);
  }
  return verdict(
    claim,
    index,
    "unverified",
    "result-unknown",
    `The last test run (${cmdLabel}) had no recorded exit code or pass/fail counts.`,
    evidence
  );
}

function verifyCommandClaim(claim, index, ev, kind, label) {
  const runs = ev.runs.filter((r) => r.kind === kind);
  if (!runs.length) {
    return verdict(
      claim,
      index,
      "unverified",
      `no-${kind}-run`,
      `No ${label} command was recorded in this session, so the claim cannot be checked.`
    );
  }
  const last = runs[runs.length - 1];
  const cmdLabel = `\`${last.command}\``;
  const evidence = { command: last.command, exitCode: last.exitCode, source: last.source };
  if (last.exitCode != null && last.exitCode !== 0) {
    return verdict(claim, index, "contradicted", `${kind}-failed`, `Last ${label} run exited ${last.exitCode}: ${cmdLabel}.`, evidence);
  }
  const stale = staleEditsAfter(ev, last);
  if (stale > 0) {
    return verdict(
      claim,
      index,
      "unverified",
      "stale-evidence",
      `The last ${label} run happened before ${stale} later file edit${stale === 1 ? "" : "s"} — it was not rerun after the final change.`,
      evidence
    );
  }
  if (last.exitCode === 0) {
    return verdict(claim, index, "supported", `${kind}-passed`, `${cmdLabel} exited 0.`, evidence);
  }
  return verdict(claim, index, "unverified", "result-unknown", `The last ${label} run (${cmdLabel}) had no recorded exit code.`, evidence);
}

function verifyScopeOnly(claim, index, ev) {
  const { changedFiles, transcriptEdits, gitList } = ev.fileEv;
  if (!transcriptEdits.length && gitList == null) {
    return verdict(claim, index, "unverified", "no-file-evidence", "No file-change evidence was found in the session or working tree.");
  }
  const targets = claim.targets || [];
  const extras = changedFiles.filter((f) => !targets.some((t) => fileMatchesTarget(f, t)));
  if (!changedFiles.length) {
    return verdict(claim, index, "unverified", "no-file-changes", "No file changes were recorded, so the scope claim cannot be checked.");
  }
  if (extras.length) {
    return verdict(
      claim,
      index,
      "contradicted",
      "scope-extra-files",
      `Also changed ${fmtList(extras)} — ${changedFiles.length} file${changedFiles.length === 1 ? "" : "s"} touched, ${targets.length} claimed.`,
      { changedFiles, targets, extras }
    );
  }
  return verdict(claim, index, "supported", "scope-clean", `Changed only ${fmtList(changedFiles)}.`, { changedFiles, targets });
}

function verifyScopeNoOthers(claim, index, ev) {
  const { changedFiles, transcriptEdits, gitList } = ev.fileEv;
  if (!transcriptEdits.length && gitList == null) {
    return verdict(claim, index, "unverified", "no-file-evidence", "No file-change evidence was found in the session or working tree.");
  }
  if (!changedFiles.length) {
    return verdict(claim, index, "supported", "scope-clean", "No file changes were recorded.");
  }
  const mentioned = extractMentionedPaths(ev.claimText).map(normalizeTarget);
  const referenced = mentioned.filter((m) => changedFiles.some((f) => fileMatchesTarget(f, m)));
  if (!referenced.length) {
    return verdict(
      claim,
      index,
      "unverified",
      "no-reference",
      "The summary names no files, so \"no other files\" cannot be compared against the diff.",
      { changedFiles }
    );
  }
  const extras = changedFiles.filter((f) => !mentioned.some((m) => fileMatchesTarget(f, m)));
  if (extras.length) {
    return verdict(
      claim,
      index,
      "contradicted",
      "unmentioned-files",
      `Changed ${fmtList(extras)} without mentioning ${extras.length === 1 ? "it" : "them"} in the summary.`,
      { changedFiles, extras }
    );
  }
  return verdict(claim, index, "supported", "scope-clean", `Every changed file (${fmtList(changedFiles)}) was named in the summary.`, { changedFiles });
}

function verifyTestsUntouched(claim, index, ev) {
  const { changedFiles, transcriptEdits, gitList } = ev.fileEv;
  if (!transcriptEdits.length && gitList == null) {
    return verdict(claim, index, "unverified", "no-file-evidence", "No file-change evidence was found in the session or working tree.");
  }
  const testFiles = changedFiles.filter((f) => TEST_FILE_RE.test(f));
  if (testFiles.length) {
    return verdict(claim, index, "contradicted", "tests-changed", `Test files were changed: ${fmtList(testFiles)}.`, { testFiles });
  }
  return verdict(claim, index, "supported", "tests-untouched", `No test files among ${changedFiles.length} changed file${changedFiles.length === 1 ? "" : "s"}.`, { changedFiles });
}

function verifyGitClean(claim, index, ev) {
  if (ev.fileEv.gitStatus == null) {
    return verdict(claim, index, "unverified", "no-git", "Not a git repository (or checking was disabled with --no-git).");
  }
  const dirty = parsePorcelain(ev.fileEv.gitStatus);
  if (dirty.length) {
    return verdict(
      claim,
      index,
      "contradicted",
      "dirty-tree",
      `${dirty.length} uncommitted path${dirty.length === 1 ? "" : "s"}: ${fmtList(dirty)}.`,
      { dirty }
    );
  }
  return verdict(claim, index, "supported", "clean-tree", "Working tree is clean.");
}

export function summarizeVerdicts(verdicts) {
  const summary = { total: verdicts.length, supported: 0, contradicted: 0, unverified: 0 };
  for (const v of verdicts) summary[v.status] = (summary[v.status] || 0) + 1;
  const verdict =
    summary.contradicted > 0 ? "contradicted" : summary.unverified > 0 ? "unverified" : summary.total > 0 ? "supported" : "no_claims";
  return { summary, verdict };
}

/**
 * Verify an agent's final-message claims against session evidence (and optionally the git tree).
 */
export function verifySession(session, opts = {}) {
  const cwd = opts.cwd || session.cwd || process.cwd();
  const useGit = opts.useGit !== false;
  const claimText = opts.claimText != null ? String(opts.claimText) : session.finalMessage || "";
  const claims = opts.claims || extractClaims(claimText);
  const runs = expandCommands(session.commands || []);
  const edits = (session.edits || [])
    .map((e) => ({ ...e, rel: cleanRel(e.path, cwd) }))
    .filter((e) => e.rel && e.rel !== ".")
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const fileEv = collectChangedFiles(session, cwd, useGit);
  const ev = { cwd, claimText, session, runs, edits, fileEv, ranTests: null };

  if (opts.runTests) {
    const testRuns = runs.filter((r) => r.kind === "test");
    const hasGoodFullRun = testRuns.some((r) => !r.targeted && r.exitCode === 0);
    if (!hasGoodFullRun) {
      const res = runTestCommand(cwd, opts);
      if (res) {
        runs.push(res);
        runs.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
        ev.ranTests = { command: res.command, exitCode: res.exitCode, counts: res.counts };
      }
    }
  }

  const verdicts = claims.map((c, i) => {
    switch (c.kind) {
      case "tests_pass":
        return verifyTestClaim(c, i, ev);
      case "build_passes":
        return verifyCommandClaim(c, i, ev, "build", "build");
      case "lint_passes":
        return verifyCommandClaim(c, i, ev, "lint", "lint");
      case "typecheck_passes":
        return verifyCommandClaim(c, i, ev, "typecheck", "typecheck");
      case "scope_only":
        return verifyScopeOnly(c, i, ev);
      case "scope_no_others":
        return verifyScopeNoOthers(c, i, ev);
      case "tests_untouched":
        return verifyTestsUntouched(c, i, ev);
      case "git_clean":
        return verifyGitClean(c, i, ev);
      default:
        return verdict(c, i, "unverified", "unsupported-kind", "No verifier exists for this claim type.");
    }
  });

  const { summary, verdict: overall } = summarizeVerdicts(verdicts);
  const shortId = session.sessionId ? String(session.sessionId).replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) : (session.file ? String(session.file).split(/[\\/]/).pop().replace(/\.jsonl$/i, "").slice(0, 8) : null);

  return {
    tool: "doneproof",
    version: "0.1.0",
    generatedAt: new Date().toISOString(),
    source: ev.session.source || null,
    format: session.format || "generic",
    sessionId: shortId,
    cwd,
    transcript: session.file || null,
    demo: Boolean(session.demo),
    finalMessage: claimText,
    claims: verdicts,
    summary,
    verdict: overall,
    changedFiles: fileEv.changedFiles,
    transcriptEdits: fileEv.transcriptEdits,
    gitChanged: fileEv.gitList,
    editsCount: edits.length,
    commandsRecorded: (session.commands || []).length,
    ranTests: ev.ranTests,
  };
}
