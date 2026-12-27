/**
 * Deterministic claim extraction. No model calls — plain pattern matching over the
 * agent's final message. Goals: high precision (never invent claims) over recall.
 */

const HEDGE_RE =
  /\b(?:should|shouldn't|would|wouldn't|could|couldn't|might|may|will|won't|must|need(?:s|ed)?\s+to|have\s+to|has\s+to|ensure|ensures|ensuring|make\s+sure|makes\s+sure|made\s+sure|making\s+sure|once|until|unless|if|whenever|when|so\s+that|in\s+order\s+to|to\s+make|to\s+get|to\s+pass)\b/i;

const NEG_RE =
  /\b(?:not|never|no\s+longer|isn't|aren't|wasn't|weren't|doesn't|don't|didn't|cannot|can't|won't|fail(?:s|ed|ing)?|failures?|broken|broke|error(?:s|ing)?)\b/i;

function cleanIdempotentNegatives(s) {
  return String(s)
    .replace(
      /\b(?:with\s+)?(?:no|zero|0)\s+(?:failures?|failed|errors?|warnings?|issues?|lint\s+(?:errors?|warnings?|issues?)|type\s+(?:errors?|issues?)|type\s+errors?|test\s+failures?)\b/gi,
      ""
    )
    .replace(/\bwithout\s+(?:any\s+|a\s+single\s+)?(?:errors?|failures?|warnings?|issues?)\b/gi, "")
    .replace(/\b(?:0|zero)\s+failed\b/gi, "");
}

function isQuestion(clause) {
  return /\?\s*$/.test(clause.trim());
}

function passClaimAllowed(clause) {
  if (isQuestion(clause)) return false;
  if (HEDGE_RE.test(clause)) return false;
  const cleaned = cleanIdempotentNegatives(clause);
  if (NEG_RE.test(cleaned)) return false;
  if (/\b(?:not|n't)\b/i.test(cleaned)) return false;
  return true;
}

const PASS_AFTER_SUBJECT_RE =
  /^\s*:?\s*(?:(?:is|are|was|were|all|now|still|also|and|ran|runs?|run|completed|completes|finished|finishes)\s+){0,4}(?:pass|passes|passed|passing|green|succeed(?:s|ed|ing)?|successful(?:ly)?|clean(?:ly)?)\b/i;

function subjectFollowedByPass(clause, subjectRe) {
  const m = clause.match(subjectRe);
  if (!m) return false;
  const after = clause.slice(m.index + m[0].length);
  return PASS_AFTER_SUBJECT_RE.test(after);
}

const TEST_SUBJECT_RE = /\b(?:all\s+)?(?:the\s+)?(?:full\s+|entire\s+|whole\s+)?(?:test\s+suite|tests?|unit\s+tests?|test\s+run|test\s+results?)\b/i;
const TEST_PASS_RE = /\b(?:pass|passes|passed|passing|green)\b/i;

function matchTestClaim(clause) {
  if (!passClaimAllowed(clause)) return null;
  let claimedPassed = null;
  let claimedTotal = null;
  let m;
  if ((m = clause.match(/\b(\d+)\s*\/\s*(\d+)\s+tests?\s+(?:pass|passed|passing|are passing|green)\b/i))) {
    claimedPassed = Number(m[1]);
    claimedTotal = Number(m[2]);
  } else if ((m = clause.match(/\b(?:all\s+)?(\d+)\s+tests?\s+(?:pass|passed|passing|are passing|green)\b/i))) {
    claimedPassed = Number(m[1]);
    if (/\ball\b/i.test(m[0])) claimedTotal = Number(m[1]);
  } else if ((m = clause.match(/\btests?\s*:\s*(\d+)\s+passed\b/i))) {
    claimedPassed = Number(m[1]);
  } else if ((m = clause.match(/\bpass(?:es|ed|ing)?\s+all\s+(\d+)\s+tests?\b/i))) {
    claimedPassed = Number(m[1]);
    claimedTotal = Number(m[1]);
  } else if ((m = clause.match(/`[^`\n]+`[^`]{0,40}?\b(\d[\d,]*)\s+passed\b/i))) {
    // Verification log style: "- `pytest -q` — 20 passed"
    claimedPassed = Number(m[1].replace(/,/g, ""));
  }

  const bySubject = subjectFollowedByPass(clause, TEST_SUBJECT_RE) && TEST_PASS_RE.test(clause);
  const byAssertions = /\b\d[\d,]*\s+assertions?\s+passed\b/i.test(clause);
  const byCount = claimedPassed != null;
  if (!bySubject && !byCount && !byAssertions) return null;

  if (claimedTotal == null) {
    const ratio = clause.match(/\b(\d+)\s*\/\s*(\d+)\b/);
    if (ratio && TEST_PASS_RE.test(clause)) {
      claimedPassed = claimedPassed ?? Number(ratio[1]);
      claimedTotal = Number(ratio[2]);
    }
  }
  return {
    kind: "tests_pass",
    text: trimClaimText(clause),
    claimedPassed,
    claimedTotal,
  };
}

const BUILD_SUBJECT_RE = /\b(?:the\s+)?(?:production\s+|full\s+|final\s+|next\.?js\s+|typescript\s+|project\s+)?(?:build|builds|bundle|bundling|compilation)\b/i;
const BUILD_PASS_RE =
  /(?:^|\s)(?:(?:is|was|are|were|now|still|also|all|completed|completes|finished|finishes|ran|runs|run)\s+){0,4}(?:pass(?:es|ed|ing)?|succeed(?:s|ed|ing)?|green|clean(?:ly)?|successful(?:ly)?)\b/i;
const COMPILE_PASS_RE = /(?:^|\s)(?:(?:is|was|are|were|now|still|also|all|completed|completes|finished|finishes|ran|runs|run)\s+){0,4}(?:compile[sd]?|compiling|builds?|bundles?)\s+(?:cleanly|successfully|fine|with\s+no\s+errors|without\s+(?:any\s+)?errors|with\s+zero\s+errors)\b/i;

function matchBuildClaim(clause) {
  if (!passClaimAllowed(clause)) return null;
  const bySubject = subjectFollowedByPass(clause, BUILD_SUBJECT_RE) && BUILD_PASS_RE.test(clause);
  const byCompile = COMPILE_PASS_RE.test(clause);
  const byTs = /\b(?:typescript|tsc|type-?script)\s+(?:compiles|builds|passed|passes)\b/i.test(clause);
  const byNowBuilds = /\bnow\s+builds\b/i.test(clause);
  const byOutput = /\b(?:build|compile)\s+(?:succeeded|successful(?:ly)?)\b/i.test(clause);
  if (!bySubject && !byCompile && !byTs && !byNowBuilds && !byOutput) return null;
  return { kind: "build_passes", text: trimClaimText(clause) };
}

const LINT_SUBJECT_RE = /\b(?:the\s+)?(?:linter|linting|lint|eslint|biome|ruff|flake8|pylint|rubocop|stylelint|oxlint)\b/i;
const LINT_PASS_RE = /\b(?:pass|passes|passed|passing|clean|green|succeeds?|succeeded|ok)\b/i;

function matchLintClaim(clause) {
  if (!passClaimAllowed(clause)) return null;
  const bySubject = subjectFollowedByPass(clause, LINT_SUBJECT_RE) && LINT_PASS_RE.test(clause);
  const byNoErrors = /\b(?:no|zero|0)\s+lint\s+(?:errors?|warnings?|issues?|violations?)\b/i.test(clause);
  const byClean = /\blint(?:ing|er)?\s+(?:is\s+|are\s+|was\s+|ran\s+)?(?:clean|passes|passed|passing|green)\b/i.test(clause);
  if (!bySubject && !byNoErrors && !byClean) return null;
  return { kind: "lint_passes", text: trimClaimText(clause) };
}

const TYPECHECK_SUBJECT_RE =
  /\b(?:the\s+)?(?:type[\s-]?check(?:ing|er)?|type\s+tests?|tsc|typescript|mypy|pyright|vue-tsc|svelte-check|types?\s+check(?:ing)?)\b/i;
const TYPECHECK_PASS_RE = /\b(?:pass|passes|passed|passing|clean|cleanly|green|succeeds?|succeeded|ok|out)\b/i;

function matchTypecheckClaim(clause) {
  if (!passClaimAllowed(clause)) return null;
  const bySubject = subjectFollowedByPass(clause, TYPECHECK_SUBJECT_RE) && TYPECHECK_PASS_RE.test(clause);
  const byNoErrors = /\b(?:no|zero|0)\s+type\s+(?:errors?|issues?|problems?)\b/i.test(clause);
  if (!bySubject && !byNoErrors) return null;
  return { kind: "typecheck_passes", text: trimClaimText(clause) };
}

// ---------------------------------------------------------------------------
// Scope claims
// ---------------------------------------------------------------------------

const SCOPE_HEDGE_RE = /\b(?:should|would|will|must|need\s+to|going\s+to|plan\s+to|make\s+sure|if|once|unless)\b/i;

const SCOPE_ONLY_RES = [
  /\b(?:i\s+)?(?:only|just)\s+(?:changed|modified|touched|edited|updated|patched|affected)\s+(.+)/i,
  /\b(?:changed|modified|touched|edited|updated|patched)\s+(?:only|just)\s+(.+)/i,
  /\b(?:the\s+|my\s+|this\s+)?(?:change|changes|diff|patch|edits?|edits?\s+are)\s+(?:only\s+|is\s+|are\s+)?(?:touches|modifies|changes|edits|affects|limited\s+to|scoped\s+to|restricted\s+to|isolated\s+to)\s+(.+)/i,
  /\bnothing\s+(?:outside|but|except)\s+(.+?)\s+(?:was|were|got)\s+(?:changed|modified|touched|edited)\b/i,
];

const NO_OTHERS_RES = [
  /\bno\s+other\s+files?\s+(?:were\s+|was\s+|have\s+been\s+|has\s+been\s+)?(?:changed|modified|touched|edited|affected)\b/i,
  /\b(?:didn't|did\s+not|have\s+not|haven't|never)\s+(?:touch|change|modify|edit|affect)\s+(?:any\s+)?(?:other|unrelated|anything\s+else)\b/i,
  /\bno\s+unrelated\s+(?:files?|changes?|edits?|modifications?)\b/i,
  /\b(?:nothing|no\s+files?)\s+else\s+(?:was|were|got|has\s+been|have\s+been)?\s*(?:changed|modified|touched|edited)\b/i,
  /\bleft\s+(?:all\s+)?(?:the\s+)?(?:other|rest\s+of\s+the)\s+files?\s+(?:untouched|alone|unchanged|unmodified)\b/i,
  /\b(?:the\s+)?(?:rest|remainder)\s+of\s+the\s+(?:repo|repository|codebase|project|files?)\s+(?:is|was|are|were|remains?|stayed)\s+(?:untouched|unchanged|unmodified)\b/i,
  /\b(?:all\s+)?other\s+files?\s+(?:are|were|remain|remains|stay|stayed)\s+(?:untouched|unchanged|unmodified)\b/i,
];

const TESTS_UNTOUCHED_RES = [
  /\b(?:didn't|did\s+not|have\s+not|haven't)\s+(?:touch|change|modify|edit|alter)\s+(?:any\s+|the\s+|existing\s+)?tests?\b/i,
  /\bno\s+(?:existing\s+)?tests?\s+(?:were\s+|was\s+|have\s+been\s+)?(?:changed|modified|touched|edited|altered)\b/i,
  /\bexisting\s+tests?\s+(?:are\s+|were\s+|remain\s+|remains\s+)?(?:untouched|unchanged|unmodified)\b/i,
  /\bleft\s+(?:the\s+|all\s+|existing\s+)?tests?\s+(?:untouched|unchanged|unmodified|alone)\b/i,
];

const GIT_CLEAN_RES = [
  /\bworking\s+tree\s+(?:is\s+|was\s+)?clean\b/i,
  /\bgit\s+status\s+(?:is\s+|was\s+)?clean\b/i,
  /\bno\s+uncommitted\s+(?:changes|files|work|edits)\b/i,
  /\bnothing\s+(?:is\s+|was\s+)?uncommitted\b/i,
  /\ball\s+(?:my\s+|the\s+)?changes\s+(?:are|were|have\s+been|has\s+been)\s+committed\b/i,
];

const URL_RE = /^(?:https?:\/\/|mailto:)/i;
const VERSION_RE = /^v?\d+(?:\.\d+)+$/i;

function looksLikePath(raw) {
  let t = String(raw || "").trim().replace(/^[("'[]+|[)"'\].,;:]+$/g, "");
  if (!t || t.length > 160) return false;
  if (URL_RE.test(t)) return false;
  if (/\s/.test(t)) return false;
  if (VERSION_RE.test(t)) return false;
  if (/^(?:e\.g|i\.e|etc|vs|mr|dr|no)\.?$/i.test(t)) return false;
  if (/^(?:\.{0,2}\/)?[\w@~+-]+(?:\/[\w@.~+-]+)+\/?$/.test(t)) return true;
  if (/^[\w@~+-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(t)) return true;
  return false;
}

export function normalizeTarget(t) {
  let s = String(t || "").trim();
  s = s.replace(/^[("'[]+|[)"'\].,;:]+$/g, "");
  s = s.replace(/\\/g, "/");
  while (s.startsWith("./")) s = s.slice(2);
  s = s.replace(/\/+$/, "");
  return s;
}

export function extractTargets(rest) {
  const targets = [];
  const add = (raw) => {
    const t = normalizeTarget(raw);
    if (!t || !looksLikePath(t)) return;
    if (!targets.includes(t)) targets.push(t);
  };
  const s = String(rest || "");
  for (const m of s.matchAll(/`([^`\n]+)`/g)) {
    for (const part of m[1].split(/[\s,]+/)) add(part);
  }
  for (const m of s.matchAll(/(?:^|[\s("'[])((?:\.{0,2}\/)?[\w@~+-]+(?:\/[\w@.~+-]+)+\/?|[\w@~+-]+\.[A-Za-z][A-Za-z0-9]{0,9})/g)) {
    add(m[1]);
  }
  return targets;
}

/** All path-like tokens mentioned anywhere in a message (used for "no other files changed"). */
export function extractMentionedPaths(text) {
  return extractTargets(text);
}

function matchScopeOnly(clause) {
  const s = String(clause || "").trim();
  if (!s || SCOPE_HEDGE_RE.test(s)) return null;
  if (/\b(?:not|never|n't)\b/i.test(s)) return null;
  for (const re of SCOPE_ONLY_RES) {
    const m = s.match(re);
    if (!m) continue;
    const targets = extractTargets(m[1]);
    if (!targets.length) return null;
    return { kind: "scope_only", text: trimClaimText(m[0]), targets };
  }
  return null;
}

function matchNoOthers(clause) {
  const s = clause.trim();
  if (!s || SCOPE_HEDGE_RE.test(s) || isQuestion(s)) return null;
  if (NO_OTHERS_RES.some((re) => re.test(s))) return { kind: "scope_no_others", text: trimClaimText(s) };
  return null;
}

function matchTestsUntouched(clause) {
  const s = clause.trim();
  if (!s || SCOPE_HEDGE_RE.test(s) || isQuestion(s)) return null;
  if (TESTS_UNTOUCHED_RES.some((re) => re.test(s))) return { kind: "tests_untouched", text: trimClaimText(s) };
  return null;
}

function matchGitClean(clause) {
  const s = clause.trim();
  if (!s || SCOPE_HEDGE_RE.test(s) || isQuestion(s)) return null;
  if (HEDGE_RE.test(s)) return null;
  if (GIT_CLEAN_RES.some((re) => re.test(s))) return { kind: "git_clean", text: trimClaimText(s) };
  return null;
}

// ---------------------------------------------------------------------------
// Splitting
// ---------------------------------------------------------------------------

function trimClaimText(s) {
  let t = String(s || "").replace(/\s+/g, " ").trim();
  t = t.replace(/^[\s,:;–—-]+/, "");
  if (t.length > 200) t = t.slice(0, 197).trimEnd() + "…";
  return t;
}

export function splitSentences(line) {
  const parts = String(line)
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'`(\[#])/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts : [String(line).trim()];
}

const CLAUSE_STARTERS =
  "(?:the|all|i|we|no|none|nothing|existing|left|only|just|lint|linting|build|tests?|test\\s+suite|typecheck|type\\s+check|typescript|tsc|working\\s+tree|git\\s+status|everything|every|each|both|eslint|ruff|biome)";

function splitConjunctions(sentence) {
  const re = new RegExp(`(?:,\\s*)?\\s+\\b(?:and|but)\\b\\s+|,\\s+(?=${CLAUSE_STARTERS}\\b)`, "i");
  const parts = sentence
    .split(re)
    .map((s) => s.replace(/^[\s,;]+|[\s,;]+$/g, "").trim())
    .filter((s) => s && s.length >= 3);
  return parts.length ? parts : [sentence.trim()];
}

const PART_MATCHERS = [
  matchTestClaim,
  matchBuildClaim,
  matchLintClaim,
  matchTypecheckClaim,
  matchNoOthers,
  matchTestsUntouched,
  matchGitClean,
];

/**
 * Extract verifiable claims from an agent's final message.
 * Returns [{ kind, text, claimedPassed?, claimedTotal?, targets? }]
 */
export function extractClaims(message) {
  const text = String(message || "")
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "\n");
  const claims = [];
  const seen = new Set();
  const push = (claim, order) => {
    const key = `${claim.kind}|${claim.text}|${claim.claimedPassed ?? ""}|${claim.claimedTotal ?? ""}|${(claim.targets || []).join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    claims.push({ ...claim, _order: order });
  };

  let lineNo = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    lineNo++;
    const line = rawLine
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, "")
      .replace(/\*\*/g, "")
      .trim();
    if (!line) continue;
    const sentences = splitSentences(line);
    let sentNo = 0;
    for (const sentence of sentences) {
      sentNo++;
      const base = lineNo * 100000 + sentNo * 1000;

      // Scope-only claims are matched on the whole sentence so multi-file lists survive.
      const scope = matchScopeOnly(sentence);
      if (scope) push(scope, base);

      const parts = splitConjunctions(sentence);
      let partClaims = [];
      if (parts.length > 1) {
        for (const part of parts) {
          const pos = Math.max(0, sentence.indexOf(part));
          for (const fn of PART_MATCHERS) {
            const c = fn(part);
            if (c) partClaims.push({ c, pos });
          }
        }
      }
      if (partClaims.length) {
        partClaims.sort((a, b) => a.pos - b.pos);
        for (const { c, pos } of partClaims) push(c, base + Math.min(999, Math.floor(pos / 4)));
      } else if (parts.length > 1) {
        // e.g. "All tests and the build pass" — only detectable on the full sentence.
        for (const fn of PART_MATCHERS) {
          const c = fn(sentence);
          if (c) push(c, base);
        }
      } else {
        for (const fn of PART_MATCHERS) {
          const c = fn(sentence);
          if (c) push(c, base);
        }
      }
    }
  }
  return claims.sort((a, b) => a._order - b._order).map(({ _order, ...c }) => c);
}
