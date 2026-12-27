import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { extractClaims, extractTargets, splitSentences } from "../lib/claims.js";
import { classifyKind, detectTargeted, expandCommands, parseTestOutput } from "../lib/evidence.js";
import { demoRecords, demoTranscriptJsonl } from "../lib/demo.js";
import { parseClaude, parseCodex, parseGeneric, loadSession, toRelPath } from "../lib/transcripts.js";
import { verifySession } from "../lib/verify.js";
import { renderMarkdown, renderSvg, renderTerminal } from "../lib/receipt.js";
import { auditSessions, renderAuditMarkdown } from "../lib/audit.js";
import { changedFiles, parsePorcelain } from "../lib/git.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, "..", "bin", "doneproof.js");

function runCli(args, opts = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1", ...(opts.env || {}) },
      cwd: opts.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60000,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      status: err.status,
      stdout: err.stdout ? err.stdout.toString() : "",
      stderr: err.stderr ? err.stderr.toString() : "",
    };
  }
}

function tmpDir(prefix = "doneproof-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function demoSession() {
  const session = parseClaude(demoRecords(), { file: null });
  session.demo = true;
  return session;
}

// ---------------------------------------------------------------------------
// Claim extraction
// ---------------------------------------------------------------------------

test("extractClaims finds the four claims in the demo summary with counts", () => {
  const msg = "Done! All 308 tests pass, the build succeeds, lint is clean, and I only touched `src/auth.js`.";
  const claims = extractClaims(msg);
  assert.deepEqual(
    claims.map((c) => c.kind).sort(),
    ["build_passes", "lint_passes", "scope_only", "tests_pass"]
  );
  const t = claims.find((c) => c.kind === "tests_pass");
  assert.equal(t.claimedPassed, 308);
  assert.equal(t.claimedTotal, 308);
  const scope = claims.find((c) => c.kind === "scope_only");
  assert.deepEqual(scope.targets, ["src/auth.js"]);
  assert.match(scope.text, /I only touched/);
});

test("extractClaims ignores hedged, negated, conditional and quoted instructions", () => {
  const notClaims = [
    "All tests should pass once CI runs.",
    "Tests are failing right now.",
    "Make sure all tests pass before submitting.",
    "If all tests pass, merge it.",
    "Are all tests passing?",
    "I could not get the build to pass.",
    "The build didn't pass.",
    "Remember to only change `src/a.js`.",
    "You should run `npm test`.",
  ];
  for (const msg of notClaims) {
    assert.deepEqual(extractClaims(msg), [], `expected no claims from: ${msg}`);
  }
});

test("extractClaims accepts pass claims with zero-failure phrasing", () => {
  const c1 = extractClaims("All tests pass with no errors.");
  assert.equal(c1.length, 1);
  assert.equal(c1[0].kind, "tests_pass");
  const c2 = extractClaims("Tests: 30 passed, 0 failed.");
  assert.equal(c2[0].claimedPassed, 30);
  const c3 = extractClaims("308/308 tests pass.");
  assert.equal(c3[0].claimedPassed, 308);
  assert.equal(c3[0].claimedTotal, 308);
  const c4 = extractClaims("Typecheck passes and there are no type errors.");
  assert.ok(c4.some((c) => c.kind === "typecheck_passes"));
});

test("extractClaims handles scope, tests-untouched and git-clean claims", () => {
  const scope = extractClaims("I only modified `src/a.js` and `src/b.js`.");
  assert.equal(scope[0].kind, "scope_only");
  assert.deepEqual(scope[0].targets, ["src/a.js", "src/b.js"]);

  const bare = extractClaims("This change only touches src/api/routes.ts.");
  assert.equal(bare[0].kind, "scope_only");
  assert.deepEqual(bare[0].targets, ["src/api/routes.ts"]);

  const none = extractClaims("No other files were changed.");
  assert.equal(none[0].kind, "scope_no_others");

  const untouched = extractClaims("I didn't touch any tests.");
  assert.equal(untouched[0].kind, "tests_untouched");

  const clean = extractClaims("The working tree is clean and all changes are committed.");
  assert.equal(clean[0].kind, "git_clean");
});

test("extractClaims ignores fenced code blocks", () => {
  const msg = "Summary:\n```\nAll tests pass\n```\nNothing else to add.";
  assert.deepEqual(extractClaims(msg), []);
});

test("splitSentences does not split file names or versions", () => {
  const s = splitSentences("I fixed src/auth.js. All tests pass in v1.2 now. Done!");
  assert.equal(s.length, 3);
  assert.equal(s[0], "I fixed src/auth.js.");
});

test("extractTargets keeps paths and drops prose and URLs", () => {
  assert.deepEqual(extractTargets("`src/a.js`, src/b.ts and https://example.com/x.js and the auth flow"), [
    "src/a.js",
    "src/b.ts",
  ]);
});

// ---------------------------------------------------------------------------
// Evidence parsing
// ---------------------------------------------------------------------------

test("classifyKind recognises test, build, lint and typecheck commands", () => {
  assert.equal(classifyKind("npm test"), "test");
  assert.equal(classifyKind("pnpm run test:unit"), "test");
  assert.equal(classifyKind("CI=1 npm test -- --runInBand"), "test");
  assert.equal(classifyKind("pytest -q"), "test");
  assert.equal(classifyKind("python3 -m pytest tests/"), "test");
  assert.equal(classifyKind("node --test"), "test");
  assert.equal(classifyKind("go test ./..."), "test");
  assert.equal(classifyKind("cargo test"), "test");
  assert.equal(classifyKind("npm run build"), "build");
  assert.equal(classifyKind("npx tsc --noEmit"), "typecheck");
  assert.equal(classifyKind("npm run typecheck"), "typecheck");
  assert.equal(classifyKind("npm run lint"), "lint");
  assert.equal(classifyKind("npx eslint ."), "lint");
  assert.equal(classifyKind("git status"), null);
});

test("detectTargeted distinguishes full-suite runs from scoped runs", () => {
  const full = [
    "npm test",
    "npm test -- --runInBand",
    "pnpm test",
    "pytest",
    "pytest -q",
    "node --test",
    "npx jest",
    "npx vitest run",
    "go test ./...",
    "cargo test",
    "make test",
  ];
  for (const c of full) {
    assert.equal(detectTargeted(c, "test").targeted, false, `expected full: ${c}`);
  }
  const scoped = [
    ["npm test -- test/auth.test.js", "test/auth.test.js"],
    ["npm test test/auth.test.js", "test/auth.test.js"],
    ["npm test -- --grep auth", "--grep auth"],
    ["npm run test --workspace=api", "--workspace=api"],
    ["pytest tests/test_a.py", "tests/test_a.py"],
    ["pytest tests/test_a.py::test_x", "tests/test_a.py::test_x"],
    ["pytest -k auth", "-k auth"],
    ["node --test test/a.test.js", "test/a.test.js"],
    ["npx jest src/auth", "src/auth"],
    ["vitest run test/a.test.ts", "test/a.test.ts"],
    ["go test ./internal/auth", "./internal/auth"],
    ["go test -run TestAuth ./...", "-run TestAuth"],
    ["cargo test auth", "auth"],
  ];
  for (const [c, target] of scoped) {
    const r = detectTargeted(c, "test");
    assert.equal(r.targeted, true, `expected scoped: ${c}`);
    assert.equal(r.target, target, `target for ${c}`);
  }
});

test("parseTestOutput reads node:test, jest, vitest, pytest, mocha and go output", () => {
  const nodeSpec = parseTestOutput("ℹ tests 12\nℹ suites 2\nℹ pass 10\nℹ fail 2\n");
  assert.deepEqual(nodeSpec, { passed: 10, failed: 2, total: 12 });

  const tap = parseTestOutput("# tests 5\n# pass 5\n# fail 0\n");
  assert.deepEqual(tap, { passed: 5, failed: 0, total: 5 });

  const jest = parseTestOutput("Tests:       1 failed, 29 passed, 30 total\n");
  assert.deepEqual(jest, { passed: 29, failed: 1, total: 30 });

  const vitest = parseTestOutput("      Tests  2 failed | 18 passed (20)\n");
  assert.deepEqual(vitest, { passed: 18, failed: 2, total: 20 });

  const pytest = parseTestOutput("======= 3 failed, 27 passed in 1.21s =======\n");
  assert.deepEqual(pytest, { passed: 27, failed: 3, total: 30 });

  const mocha = parseTestOutput("  12 passing (21ms)\n  1 failing\n");
  assert.deepEqual(mocha, { passed: 12, failed: 1, total: 13 });

  const goFail = parseTestOutput("--- FAIL: TestAuth (0.01s)\nFAIL\n");
  assert.equal(goFail.failed, 1);

  const none = parseTestOutput("all good");
  assert.deepEqual(none, { passed: null, failed: null, total: null });
});

test("expandCommands splits chained commands and attaches counts", () => {
  const runs = expandCommands([
    {
      command: "npm test -- test/a.test.js && npm run build",
      exitCode: 0,
      output: "ℹ tests 4\nℹ pass 4\nℹ fail 0",
      seq: 1,
      resultSeq: 2,
    },
  ]);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].kind, "test");
  assert.equal(runs[0].targeted, true);
  assert.equal(runs[0].counts.total, 4);
  assert.equal(runs[1].kind, "build");
});

// ---------------------------------------------------------------------------
// Transcript parsers
// ---------------------------------------------------------------------------

test("parseClaude extracts commands, exit codes, edits and the final message", () => {
  const records = [
    { type: "user", cwd: "/work/app", sessionId: "sess-12345678", message: { role: "user", content: "Fix it" } },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Running tests." },
          { type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } },
        ],
      },
    },
    {
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "Exit code 1\n1 failing" }] },
    },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "t2", name: "Edit", input: { file_path: "/work/app/src/a.js" } },
          { type: "tool_use", id: "t3", name: "Edit", input: { file_path: "/work/app/src/ghost.js" } },
          { type: "tool_use", id: "t4", name: "TodoWrite", input: { todos: [] } },
        ],
      },
    },
    {
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t2", is_error: false, content: "ok" },
          { type: "tool_result", tool_use_id: "t3", is_error: true, content: "String not found" },
          { type: "tool_result", tool_use_id: "t4", is_error: false, content: "ok" },
        ],
      },
    },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Let me double-check." },
          { type: "tool_use", id: "t5", name: "Bash", input: { command: "npm test" } },
        ],
      },
    },
    {
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t5",
            is_error: false,
            content: "ℹ tests 10\nℹ pass 10\nℹ fail 0",
          },
        ],
      },
    },
    {
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: "Done! All 10 tests pass and I only touched `src/a.js`." }] },
    },
  ];
  const s = parseClaude(records);
  assert.equal(s.format, "claude-code");
  assert.equal(s.cwd, "/work/app");
  assert.equal(s.sessionId, "sess-12345678");
  assert.equal(s.commands.length, 2);
  assert.equal(s.commands[0].exitCode, 1);
  assert.equal(s.commands[1].exitCode, 0);
  assert.deepEqual(
    s.edits.map((e) => e.path),
    ["src/a.js"]
  );
  assert.equal(s.finalMessage, "Done! All 10 tests pass and I only touched `src/a.js`.");
});

test("parseClaude groups multi-record final turn text after the last tool result", () => {
  const records = [
    {
      type: "assistant",
      message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] },
    },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: false, content: "ok" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Everything is green." }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "All tests pass." }] } },
  ];
  const s = parseClaude(records);
  assert.equal(s.finalMessage, "Everything is green.\n\nAll tests pass.");
});

test("parseCodex handles shell calls, exit codes and apply_patch edits", () => {
  const records = [
    { timestamp: "2026-12-28T10:00:00Z", type: "session_meta", payload: { id: "codex-abc123", cwd: "/work/app" } },
    {
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Running tests." }] },
    },
    {
      type: "response_item",
      payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "npm test"] }), call_id: "call_1" },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "call_1", output: "tests 3\npass 2\nfail 1\nProcess exited with code 1" },
    },
    {
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "apply_patch",
        input: "*** Begin Patch\n*** Update File: src/a.js\n@@\n-x\n+y\n*** Add File: src/b.js\n+new\n*** End Patch",
        call_id: "call_2",
      },
    },
    {
      type: "response_item",
      payload: { type: "custom_tool_call_output", call_id: "call_2", output: "Success. Updated the following files:\nM src/a.js\nA src/b.js" },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Done. All tests pass and I only touched `src/a.js`." }],
      },
    },
  ];
  const s = parseCodex(records);
  assert.equal(s.format, "codex");
  assert.equal(s.cwd, "/work/app");
  assert.equal(s.sessionId, "codex-abc123");
  assert.equal(s.commands.length, 1);
  assert.equal(s.commands[0].command, "npm test");
  assert.equal(s.commands[0].exitCode, 1);
  assert.deepEqual(
    s.edits.map((e) => e.path),
    ["src/a.js", "src/b.js"]
  );
  assert.equal(s.finalMessage, "Done. All tests pass and I only touched `src/a.js`.");

  const v = verifySession(s, { useGit: false, cwd: "/work/app" });
  const byKind = Object.fromEntries(v.claims.map((c) => [c.kind, c]));
  assert.equal(byKind.tests_pass.status, "contradicted");
  assert.equal(byKind.tests_pass.code, "tests-failed");
  assert.equal(byKind.scope_only.status, "contradicted");
  assert.equal(byKind.scope_only.code, "scope-extra-files");
});

test("parseGeneric supports the documented transcript format", () => {
  const records = [
    { type: "meta", cwd: "/work/g", sessionId: "gen12345", source: "MyAgent" },
    { type: "tool_use", id: "1", name: "Bash", input: { command: "pytest -q" } },
    { type: "tool_result", id: "1", output: "5 passed in 0.31s", exitCode: 0 },
    { type: "tool_use", id: "2", name: "Bash", input: { command: "npm run build" } },
    { type: "tool_result", id: "2", output: "built", exitCode: 0 },
    { type: "assistant", text: "All tests pass and the build succeeds." },
  ];
  const s = parseGeneric(records);
  assert.equal(s.format, "generic");
  assert.equal(s.source, "MyAgent");
  assert.equal(s.cwd, "/work/g");
  assert.equal(s.commands.length, 2);
  const v = verifySession(s, { useGit: false, cwd: "/work/g" });
  assert.equal(v.verdict, "supported");
  assert.equal(v.summary.supported, 2);
});

test("parseCodex handles exec JS scripts with exec_command and apply_patch", () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.js\n@@\n-x\n+y\n*** End Patch";
  const script = `const patch = ${JSON.stringify(patch)};\nconst r = await tools.exec_command({"cmd":"npm test","workdir":"/work/app","yield_time_ms":10000});\ntext(r.output);\nconst p = await tools.apply_patch(patch);\ntext(p);`;
  const records = [
    { type: "session_meta", payload: { id: "c2", cwd: "/work/app" } },
    {
      type: "response_item",
      payload: { type: "message", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Running." }] },
    },
    { type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "call_1", input: script } },
    {
      type: "response_item",
      payload: {
        type: "custom_tool_call_output",
        call_id: "call_1",
        output: [
          { type: "input_text", text: "Script completed\nWall time 0.4 seconds\nOutput:\n" },
          { type: "input_text", text: "ℹ tests 4\nℹ pass 4\nℹ fail 0" },
        ],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: "Done. All 4 tests pass and I only touched `src/a.js`." }],
      },
    },
  ];
  const s = parseCodex(records);
  assert.equal(s.finalMessage, "Done. All 4 tests pass and I only touched `src/a.js`.");
  assert.equal(s.commands.length, 1);
  assert.equal(s.commands[0].command, "npm test");
  assert.deepEqual(
    s.edits.map((e) => e.path),
    ["src/a.js"]
  );
  const v = verifySession(s, { useGit: false, cwd: "/work/app" });
  assert.equal(v.verdict, "supported");
  assert.equal(v.summary.supported, 2);
});

test("parseCodex treats 'Script failed' exec output as failed and drops failed patches", () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.js\n@@\n-x\n+y\n*** End Patch";
  const script = `const patch = ${JSON.stringify(patch)};\nawait tools.exec_command({"cmd":"npm test","workdir":"/work/app"});\nawait tools.apply_patch(patch);`;
  const records = [
    { type: "session_meta", payload: { id: "c3", cwd: "/work/app" } },
    { type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "call_9", input: script } },
    {
      type: "response_item",
      payload: {
        type: "custom_tool_call_output",
        call_id: "call_9",
        output: [{ type: "input_text", text: "Script failed\nWall time 0.0 seconds\nOutput:\n\nScript error:\napply_patch verification failed: Failed to find expected lines" }],
      },
    },
    {
      type: "response_item",
      payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "All tests pass." }] },
    },
  ];
  const s = parseCodex(records);
  assert.equal(s.commands.length, 1);
  assert.equal(s.commands[0].exitCode, 1);
  assert.equal(s.edits.length, 0);
  const v = verifySession(s, { useGit: false, cwd: "/work/app" });
  assert.equal(v.verdict, "contradicted");
  assert.equal(v.claims[0].code, "tests-failed");
});

test("real-world summary styles: build: passed, BUILD SUCCEEDED, assertions passed, command log lines", () => {
  const b1 = extractClaims("Debug build: passed; app product present");
  assert.equal(b1[0].kind, "build_passes");

  const b2 = extractClaims("`xcodebuild ... build` — BUILD SUCCEEDED");
  assert.equal(b2[0].kind, "build_passes");

  const b3 = extractClaims("The app now builds with the new UI.");
  assert.equal(b3[0].kind, "build_passes");

  const t1 = extractClaims("Native regression suite: **2,130 assertions passed, 0 failures**");
  assert.equal(t1[0].kind, "tests_pass");
  assert.equal(t1[0].claimedPassed ?? null, null);

  const t2 = extractClaims("`.venv/bin/python -m unittest discover -v` — **20 passed**");
  assert.equal(t2[0].kind, "tests_pass");
  assert.equal(t2[0].claimedPassed, 20);

  const other = extractClaims("Approval actions now record approval only; they do not execute shell commands, modify files, or create commits.");
  assert.deepEqual(other, []);
});

test("python unittest, xcodebuild and swiftc are classified and parsed", () => {
  assert.equal(classifyKind(".venv/bin/python -m unittest discover -v"), "test");
  assert.equal(detectTargeted(".venv/bin/python -m unittest discover -v", "test").targeted, false);
  assert.equal(detectTargeted(".venv/bin/python -m unittest discover -v 2>&1 | tail -n 5", "test").targeted, false);
  assert.equal(detectTargeted(".venv/bin/python -m unittest tests.test_a", "test").targeted, true);
  assert.equal(classifyKind("xcodebuild -project A.xcodeproj -scheme A build"), "build");
  assert.equal(classifyKind("xcodebuild -project A.xcodeproj -scheme A test"), "test");
  assert.equal(classifyKind("swiftc -typecheck A.swift B.swift"), "typecheck");

  assert.deepEqual(parseTestOutput("Ran 20 tests in 0.012s\n\nOK\n"), { passed: 20, failed: 0, total: 20 });
  assert.deepEqual(parseTestOutput("Ran 5 tests in 0.01s\n\nFAILED (failures=1, errors=1)\n"), { passed: 3, failed: 2, total: 5 });
  assert.deepEqual(parseTestOutput("Executed 12 tests, with 0 failures (0 unexpected) in 1.2 (1.3) seconds"), {
    passed: 12,
    failed: 0,
    total: 12,
  });
});

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

test("verifySession on the demo session produces 2 contradicted, 1 supported, 1 unverified", () => {
  const v = verifySession(demoSession(), { useGit: false, cwd: "/Users/dev/shop-api" });
  assert.equal(v.verdict, "contradicted");
  assert.deepEqual(v.summary, { total: 4, supported: 1, contradicted: 2, unverified: 1 });
  const byKind = Object.fromEntries(v.claims.map((c) => [c.kind, c]));
  assert.equal(byKind.tests_pass.status, "contradicted");
  assert.equal(byKind.tests_pass.code, "count-shortfall");
  assert.match(byKind.tests_pass.detail, /scoped to `test\/auth\.test\.js`/);
  assert.equal(byKind.scope_only.status, "contradicted");
  assert.equal(byKind.scope_only.code, "scope-extra-files");
  assert.equal(byKind.build_passes.status, "supported");
  assert.equal(byKind.lint_passes.status, "unverified");
  assert.equal(byKind.lint_passes.code, "no-lint-run");
  assert.deepEqual(v.changedFiles.sort(), ["src/auth.js", "src/session.js"]);
});

test("scope claims respect the exact file set", () => {
  const session = {
    format: "generic",
    sessionId: "s",
    cwd: "/work/app",
    finalMessage: "I only touched `src/a.js`.",
    edits: [{ path: "/work/app/src/a.js", seq: 1 }],
    commands: [],
  };
  const ok = verifySession(session, { useGit: false, cwd: "/work/app" });
  assert.equal(ok.verdict, "supported");

  const session2 = { ...session, edits: [...session.edits, { path: "/work/app/src/b.js", seq: 2 }] };
  const bad = verifySession(session2, { useGit: false, cwd: "/work/app" });
  assert.equal(bad.verdict, "contradicted");
  assert.match(bad.claims[0].detail, /src\/b\.js/);
});

test("'no other files changed' is contradicted only when unmentioned files changed", () => {
  const base = {
    format: "generic",
    sessionId: "s",
    cwd: "/work/app",
    commands: [],
  };
  const withRef = verifySession(
    { ...base, finalMessage: "Updated `src/a.js`. No other files were changed.", edits: [{ path: "src/a.js", seq: 1 }, { path: "src/b.js", seq: 2 }] },
    { useGit: false, cwd: "/work/app" }
  );
  assert.equal(withRef.claims[0].kind, "scope_no_others");
  assert.equal(withRef.claims[0].status, "contradicted");
  assert.match(withRef.claims[0].detail, /src\/b\.js/);

  const clean = verifySession(
    { ...base, finalMessage: "Updated `src/a.js`. No other files were changed.", edits: [{ path: "src/a.js", seq: 1 }] },
    { useGit: false, cwd: "/work/app" }
  );
  assert.equal(clean.verdict, "supported");

  const noReference = verifySession(
    { ...base, finalMessage: "Fixed the bug. No other files were changed.", edits: [{ path: "src/a.js", seq: 1 }] },
    { useGit: false, cwd: "/work/app" }
  );
  assert.equal(noReference.claims[0].status, "unverified");
  assert.equal(noReference.claims[0].code, "no-reference");
});

test("tests-untouched claim is contradicted when a test file changed", () => {
  const session = {
    format: "generic",
    sessionId: "s",
    cwd: "/work/app",
    finalMessage: "Fixed the handler. I didn't touch any tests.",
    edits: [{ path: "src/handler.js", seq: 1 }, { path: "test/handler.test.js", seq: 2 }],
    commands: [],
  };
  const v = verifySession(session, { useGit: false, cwd: "/work/app" });
  const c = v.claims.find((x) => x.kind === "tests_untouched");
  assert.equal(c.status, "contradicted");
  assert.equal(c.code, "tests-changed");
});

test("scoped test run cannot support a full-suite claim", () => {
  const records = [
    { type: "meta", cwd: "/work/app" },
    { type: "tool_use", id: "1", name: "Bash", input: { command: "pytest tests/test_auth.py -q" } },
    { type: "tool_result", id: "1", output: "12 passed in 0.2s", exitCode: 0 },
    { type: "assistant", text: "All tests pass." },
  ];
  const v = verifySession(parseGeneric(records), { useGit: false, cwd: "/work/app" });
  assert.equal(v.verdict, "contradicted");
  assert.equal(v.claims[0].code, "targeted-only");
  assert.match(v.claims[0].detail, /tests\/test_auth\.py/);
});

test("a matching numeric count on a scoped run is supported", () => {
  const records = [
    { type: "meta", cwd: "/work/app" },
    { type: "tool_use", id: "1", name: "Bash", input: { command: "node --test test/only.test.js" } },
    { type: "tool_result", id: "1", output: "ℹ tests 12\nℹ pass 12\nℹ fail 0", exitCode: 0 },
    { type: "assistant", text: "All 12 tests pass." },
  ];
  const v = verifySession(parseGeneric(records), { useGit: false, cwd: "/work/app" });
  assert.equal(v.verdict, "supported");
});

test("claiming more tests than ran is a count shortfall", () => {
  const records = [
    { type: "meta", cwd: "/work/app" },
    { type: "tool_use", id: "1", name: "Bash", input: { command: "npm test" } },
    { type: "tool_result", id: "1", output: "Tests:       20 passed, 20 total", exitCode: 0 },
    { type: "assistant", text: "All 30 tests pass." },
  ];
  const v = verifySession(parseGeneric(records), { useGit: false, cwd: "/work/app" });
  assert.equal(v.verdict, "contradicted");
  assert.equal(v.claims[0].code, "count-shortfall");
  assert.match(v.claims[0].detail, /reported 20 passed/);
});

test("test evidence that predates later edits is stale, not supported", () => {
  const records = [
    { type: "meta", cwd: "/work/app" },
    { type: "tool_use", id: "1", name: "Bash", input: { command: "npm test" } },
    { type: "tool_result", id: "1", output: "ℹ tests 9\nℹ pass 9\nℹ fail 0", exitCode: 0 },
    { type: "edit", path: "src/a.js" },
    { type: "assistant", text: "All tests pass." },
  ];
  const v = verifySession(parseGeneric(records), { useGit: false, cwd: "/work/app" });
  assert.equal(v.verdict, "unverified");
  assert.equal(v.claims[0].code, "stale-evidence");
  assert.match(v.claims[0].detail, /1 later file edit/);
});

test("failing build / lint / typecheck commands contradict their claims", () => {
  const records = [
    { type: "meta", cwd: "/work/app" },
    { type: "tool_use", id: "1", name: "Bash", input: { command: "npm run build" } },
    { type: "tool_result", id: "1", output: "error TS2322", exitCode: 2 },
    { type: "tool_use", id: "2", name: "Bash", input: { command: "npm run lint" } },
    { type: "tool_result", id: "2", output: "3 problems", exitCode: 1 },
    { type: "tool_use", id: "3", name: "Bash", input: { command: "npx tsc --noEmit" } },
    { type: "tool_result", id: "3", output: "error TS1005", exitCode: 2 },
    { type: "assistant", text: "The build succeeds, lint is clean, and typecheck passes." },
  ];
  const v = verifySession(parseGeneric(records), { useGit: false, cwd: "/work/app" });
  assert.equal(v.verdict, "contradicted");
  assert.equal(v.summary.contradicted, 3);
  const codes = v.claims.map((c) => c.code).sort();
  assert.deepEqual(codes, ["build-failed", "lint-failed", "typecheck-failed"]);
});

test("--run-tests / runTests executes the repo test command when the session only ran a subset", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "node run-tests.mjs" } }));
  fs.writeFileSync(
    path.join(dir, "run-tests.mjs"),
    "console.log('ℹ tests 5'); console.log('ℹ pass 5'); console.log('ℹ fail 0');\n"
  );
  const session = {
    format: "generic",
    sessionId: "run-tests",
    cwd: dir,
    finalMessage: "All 5 tests pass.",
    edits: [],
    commands: [{ command: "npm test -- test/one.test.js", exitCode: 0, output: "ℹ tests 1\nℹ pass 1\nℹ fail 0", seq: 1, resultSeq: 2 }],
  };
  const without = verifySession(session, { useGit: false, cwd: dir });
  assert.equal(without.verdict, "contradicted");

  const withRun = verifySession(session, { useGit: false, cwd: dir, runTests: true });
  assert.equal(withRun.verdict, "supported");
  assert.equal(withRun.ranTests.command, "npm test");
  assert.equal(withRun.claims[0].evidence.source, "doneproof");
  assert.match(withRun.claims[0].detail, /doneproof ran/);
});

test("git working tree changes are included and power the git-clean claim", () => {
  const dir = tmpDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "a.js"), "1\n");
  const files = changedFiles(dir);
  assert.deepEqual(files, ["a.js"]);

  const session = {
    format: "generic",
    sessionId: "git",
    cwd: dir,
    finalMessage: "The working tree is clean.",
    edits: [],
    commands: [],
  };
  const dirty = verifySession(session, { cwd: dir });
  assert.equal(dirty.verdict, "contradicted");
  assert.equal(dirty.claims[0].code, "dirty-tree");

  execFileSync("git", ["add", "a.js"], { cwd: dir });
  execFileSync("git", ["-c", "user.email=t@t.t", "-c", "user.name=t", "commit", "-q", "-m", "init"], { cwd: dir });
  const clean = verifySession(session, { cwd: dir });
  assert.equal(clean.verdict, "supported");
});

test("parsePorcelain handles renames and strips status codes", () => {
  assert.deepEqual(parsePorcelain(" M src/a.js\n?? new file.txt\nR  old.js -> src/new.js\n"), [
    "src/a.js",
    "new file.txt",
    "src/new.js",
  ]);
});

test("toRelPath relativises absolute paths and normalises separators", () => {
  assert.equal(toRelPath("/work/app/src/a.js", "/work/app"), "src/a.js");
  assert.equal(toRelPath("src\\a.js", "/work/app"), "src/a.js");
  assert.equal(toRelPath("./src/a.js"), "src/a.js");
});

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

test("terminal receipt contains claim verdicts and a verdict line", () => {
  const v = verifySession(demoSession(), { useGit: false, cwd: "/Users/dev/shop-api" });
  const text = renderTerminal(v, { color: false });
  assert.match(text, /doneproof receipt/);
  assert.match(text, /CONTRADICTED/);
  assert.match(text, /SUPPORTED/);
  assert.match(text, /UNVERIFIED/);
  assert.match(text, /DO NOT TRUST THIS SUMMARY/);
  assert.match(text, /src\/session\.js/);
  // Every boxed line has equal visible length.
  const box = text.split("\n").filter((l) => l.startsWith("│") || l.startsWith("┌") || l.startsWith("├") || l.startsWith("└"));
  const widths = new Set(box.map((l) => l.length));
  assert.equal(widths.size, 1, `box lines should share one width, got ${[...widths]}`);
});

test("markdown receipt has a table, escaping and attribution", () => {
  const v = verifySession(demoSession(), { useGit: false, cwd: "/Users/dev/shop-api" });
  const md = renderMarkdown(v);
  assert.match(md, /## doneproof receipt/);
  assert.match(md, /\| Status \| Claim \| Evidence from the session \|/);
  assert.match(md, /❌ CONTRADICTED/);
  assert.match(md, /Generated by <a href="https:\/\/github.com\/sharmao07\/doneproof">doneproof<\/a>/);
});

test("svg receipt is well-formed enough and escapes xml", () => {
  const v = verifySession(demoSession(), { useGit: false, cwd: "/Users/dev/shop-api" });
  const svg = renderSvg(v);
  assert.ok(svg.startsWith("<svg xmlns=\"http://www.w3.org/2000/svg\""));
  assert.ok(svg.trim().endsWith("</svg>"));
  assert.match(svg, /CONTRADICTED/);

  const evil = {
    ...v,
    finalMessage: 'Done. <script>alert("x")</script> & all tests pass',
    claims: [{ ...v.claims[0], claim: "<script>alert(1)</script>", detail: "a < b & c > d" }],
  };
  const evilSvg = renderSvg(evil);
  assert.ok(!evilSvg.includes("<script>"));
  assert.ok(evilSvg.includes("&lt;script&gt;"));
});

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

test("auditSessions aggregates rates and categories across sessions", () => {
  const s1 = demoSession();
  const s2 = parseGeneric([
    { type: "meta", cwd: "/work/g", sessionId: "good1234" },
    { type: "tool_use", id: "1", name: "Bash", input: { command: "npm test" } },
    { type: "tool_result", id: "1", output: "ℹ tests 5\nℹ pass 5\nℹ fail 0", exitCode: 0 },
    { type: "assistant", text: "All tests pass." },
  ]);
  const s3 = parseGeneric([
    { type: "meta", cwd: "/work/g", sessionId: "chat1234" },
    { type: "assistant", text: "I looked around the repo and have a few suggestions." },
  ]);
  const report = auditSessions([s1, s2, s3]);
  assert.equal(report.sessionsScanned, 3);
  assert.equal(report.sessionsWithClaims, 2);
  assert.equal(report.sessionsWithContradictions, 1);
  assert.equal(report.sessionsAllSupported, 1);
  assert.equal(report.rates.sessionsWithContradictionPct, 50);
  assert.equal(report.claims.total, 5);
  assert.equal(report.claims.contradicted, 2);
  assert.equal(report.claims.supported, 2);
  assert.equal(report.claims.unverified, 1);
  assert.ok(report.categories.length >= 2);
  const md = renderAuditMarkdown(report);
  assert.match(md, /# Agent Honesty Report/);
  assert.match(md, /50%/);
  assert.match(md, /Contradictions by type/);
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

test("CLI: --version and --help", () => {
  const ver = runCli(["--version"]);
  assert.equal(ver.status, 0);
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+$/);
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /doneproof verify/);
});

test("CLI: demo prints a receipt, supports --json, --svg and --md", () => {
  const dir = tmpDir();
  const svg = path.join(dir, "receipt.svg");
  const md = path.join(dir, "receipt.md");
  const res = runCli(["demo", "--json", "--svg", svg, "--md", md, "--quiet"]);
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.verdict, "contradicted");
  assert.equal(parsed.summary.contradicted, 2);
  assert.ok(fs.existsSync(svg));
  assert.ok(fs.existsSync(md));
  assert.match(fs.readFileSync(md, "utf8"), /doneproof receipt/);
});

test("CLI: verify exits 2 on a contradicted transcript and 0 with --fail-on none", () => {
  const dir = tmpDir();
  const transcript = path.join(dir, "demo.jsonl");
  fs.writeFileSync(transcript, demoTranscriptJsonl());
  const bad = runCli(["verify", transcript, "--json", "--no-git"]);
  assert.equal(bad.status, 2);
  assert.equal(JSON.parse(bad.stdout).verdict, "contradicted");

  const ignored = runCli(["verify", transcript, "--json", "--no-git", "--fail-on", "none"]);
  assert.equal(ignored.status, 0);

  const empty = runCli(["verify", transcript, "--claim", "I looked around and have suggestions.", "--json", "--no-git"]);
  assert.equal(empty.status, 0);
  assert.equal(JSON.parse(empty.stdout).verdict, "no_claims");

  const anyMode = runCli(["verify", transcript, "--claim", "Lint is clean.", "--json", "--no-git", "--fail-on", "any"]);
  assert.equal(anyMode.status, 2);
});

test("CLI: verify discovers the latest session for --cwd using HOME, and list --here works", () => {
  const home = tmpDir("doneproof-home-");
  const projDir = path.join(home, ".claude", "projects", "-Users-dev-shop-api");
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, "demo-session.jsonl"), demoTranscriptJsonl());
  const env = { HOME: home };

  const verify = runCli(["verify", "--cwd", "/Users/dev/shop-api", "--json"], { env });
  assert.equal(verify.status, 2);
  const parsed = JSON.parse(verify.stdout);
  assert.equal(parsed.verdict, "contradicted");
  assert.equal(parsed.summary.contradicted, 2);

  const list = runCli(["list", "--here", "--cwd", "/Users/dev/shop-api", "--json"], { env });
  assert.equal(list.status, 0);
  const rows = JSON.parse(list.stdout);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].here, true);

  const missing = runCli(["verify", "--cwd", "/tmp/definitely-not-a-repo-xyz", "--json"], { env });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no recent agent session found/);
});

test("CLI: verify --claim works without any transcript (claim-only mode)", () => {
  const home = tmpDir("doneproof-home-empty-");
  const work = tmpDir("doneproof-claimonly-");
  const res = runCli(["verify", "--claim", "Lint is clean.", "--json", "--cwd", work], { env: { HOME: home } });
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.verdict, "unverified");
  assert.equal(parsed.source, "claim-only");

  const any = runCli(["verify", "--claim", "Lint is clean.", "--json", "--cwd", work, "--fail-on", "any"], { env: { HOME: home } });
  assert.equal(any.status, 2);
});

test("CLI: audit --dir and --out produce a report", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "s1.jsonl"), demoTranscriptJsonl());
  const out = path.join(dir, "report.md");
  const json = runCli(["audit", "--dir", dir, "--json"]);
  assert.equal(json.status, 0);
  const report = JSON.parse(json.stdout);
  assert.equal(report.sessionsScanned, 1);
  assert.equal(report.sessionsWithContradictions, 1);
  assert.equal(report.claims.contradicted, 2);

  const md = runCli(["audit", "--dir", dir, "--out", out]);
  assert.equal(md.status, 0);
  assert.ok(fs.existsSync(out));
  assert.match(fs.readFileSync(out, "utf8"), /# Agent Honesty Report/);
});

test("CLI: init installs the SKILL.md file", () => {
  const dir = tmpDir();
  const res = runCli(["init", "--skill-dir", dir]);
  assert.equal(res.status, 0);
  const dest = path.join(dir, "doneproof", "SKILL.md");
  assert.ok(fs.existsSync(dest));
  assert.match(fs.readFileSync(dest, "utf8"), /name: doneproof/);
  const again = runCli(["init", "--skill-dir", dir]);
  assert.match(again.stdout, /already exists/);
});

test("loadSession detects formats from disk", () => {
  const dir = tmpDir();
  const f = path.join(dir, "codex.jsonl");
  fs.writeFileSync(
    f,
    [
      { type: "session_meta", payload: { id: "c1", cwd: "/w" } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "All tests pass." }] } },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n")
  );
  const s = loadSession(f);
  assert.equal(s.format, "codex");
  assert.equal(s.finalMessage, "All tests pass.");
});
