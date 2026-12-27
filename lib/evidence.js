import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const KINDS = ["test", "build", "lint", "typecheck"];

export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text || "").replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
}

/** Split a shell command on &&, ||, ; and newlines, respecting simple quotes. */
export function splitCommandChain(command) {
  const s = String(command || "");
  const parts = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < s.length) {
        cur += s[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "&" && s[i + 1] === "&") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    if (ch === "|" && s[i + 1] === "|") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    if (ch === "|") {
      // Pipeline: keep it as one part (exit code reflects the last command).
      cur += ch;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function stripEnvPrefix(s) {
  return s.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "");
}

export function unwrapShell(command) {
  let t = stripEnvPrefix(String(command || "").trim());
  for (let depth = 0; depth < 3; depth++) {
    const m = t.match(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh\s+-[lc]+\s+(['"])([\s\S]*)\1\s*$/);
    if (!m) break;
    t = stripEnvPrefix(m[2].trim());
  }
  return t;
}

function tokenize(command) {
  const out = [];
  const re = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
  let m;
  while ((m = re.exec(command))) {
    let tok = m[0];
    if ((tok.startsWith('"') && tok.endsWith('"')) || (tok.startsWith("'") && tok.endsWith("'"))) {
      tok = tok.slice(1, -1);
    }
    out.push(tok);
  }
  return out;
}

const TEST_PATTERNS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w.:-]+)?\b/i,
  /\b(?:npx|pnpm\s+exec|pnpm\s+dlx|yarn\s+dlx|bunx|yarn\s+exec)\s+(?:jest|vitest|mocha)\b/i,
  /(?:^|[\s/])(?:jest|vitest|mocha)(?:\s|$)/i,
  /\bpytest\b/i,
  /\bpython[0-9.]*\s+-m\s+pytest\b/i,
  /\bnode\s+--test\b/i,
  /\b(?:go|cargo|dotnet|mix|deno|swift|zig)\s+test\b/i,
  /\b(?:bundle\s+exec\s+)?(?:rspec|rake\s+test)\b/i,
  /\bphpunit\b/i,
  /\bmake\s+test\b/i,
  /\bctest\b/i,
  /\b(?:tox|nox)\b\s*(?:$|\s+-)/i,
  /\b(?:turbo|nx)\s+(?:run\s+)?test(?::[\w.:-]+)?\b/i,
  /\bsbt\s+test\b/i,
  /\bplaywright\s+test\b/i,
  /\bcypress\s+run\b/i,
];

const LINT_PATTERNS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint(?::[\w.:-]+)?\b/i,
  /\b(?:npx\s+|pnpm\s+exec\s+|bunx\s+)?(?:eslint|oxlint|flake8|pylint|golangci-lint|rubocop|stylelint)\b/i,
  /\bbiome\s+(?:check|lint)\b/i,
  /\bruff\s+(?:check|lint)\b/i,
  /\bprettier\b[^\n]*--check\b/i,
];

const TYPECHECK_PATTERNS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:typecheck|type-check|types|tsc)(?::[\w.:-]+)?\b/i,
  /\btsc\b[^\n]*--noEmit\b/i,
  /\b(?:vue-tsc|svelte-check|mypy|pyright|basedpyright)\b/i,
];

const BUILD_PATTERNS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build(?::[\w.:-]+)?\b/i,
  /\b(?:cargo|go|dotnet|swift|zig|docker|podman|docker-compose)\s+(?:compose\s+)?build\b/i,
  /\b(?:next|vite|turbo|nuxt|astro|webpack|rollup|esbuild|parcel|remix|expo)\s+build\b/i,
  /\btsc\b/i,
  /(?:^|[;&]\s*)make(?:\s+(?:all|build))?\s*$/i,
  /\bmvn\b[^\n]*\b(?:package|compile|install)\b/i,
  /\bgradlew?\b[^\n]*\bbuild\b/i,
  /\bcmake\s+--build\b/i,
];

export function classifyKind(rawCommand) {
  const command = unwrapShell(rawCommand);
  if (!command) return null;
  if (TEST_PATTERNS.some((re) => re.test(command))) return "test";
  if (LINT_PATTERNS.some((re) => re.test(command))) return "lint";
  if (TYPECHECK_PATTERNS.some((re) => re.test(command))) return "typecheck";
  if (BUILD_PATTERNS.some((re) => re.test(command))) return "build";
  return null;
}

const JS_TEST_FLAG_RE =
  /--(?:grep|testNamePattern|test-name-pattern|shard|project|group)\b|(?:^|\s)(?:-t|-g)(?:\s|=|$)/;

function positionalTokens(tokens) {
  return tokens.filter((t) => t && !t.startsWith("-"));
}

function scopingFlagTarget(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^--?(?:workspace|filter|project|grep|testNamePattern|test-name-pattern|shard|group|testPathPattern|test-path-pattern|only|dir|package)$/.test(t) && tokens[i + 1]) {
      return `${t} ${tokens[i + 1]}`;
    }
    if (/^--(?:workspace|filter|project|grep|testNamePattern|test-name-pattern|shard|group|testPathPattern|test-path-pattern|only|dir|package)=/.test(t)) {
      return t;
    }
    if (/^-(?:k|m|t|g|w)$/.test(t) && tokens[i + 1]) return `${t} ${tokens[i + 1]}`;
  }
  return null;
}

/**
 * Decide whether a test command only ran a subset (a file, a name filter, a workspace…).
 * Returns { targeted, target }.
 */
export function detectTargeted(rawCommand, kind) {
  if (kind !== "test") return { targeted: false, target: null };
  const cmd = unwrapShell(rawCommand);
  const tokens = tokenize(cmd);
  const flagTarget = scopingFlagTarget(tokens);

  // npm / pnpm / yarn / bun test
  const pm = cmd.match(/\b(npm|pnpm|yarn|bun)\s+(?:run\s+)?(test(?::[\w.:-]+)?)\b([\s\S]*)$/i);
  if (pm) {
    const manager = pm[1].toLowerCase();
    const rest = pm[3] || "";
    const restTokens = tokenize(rest);
    let args = [];
    const dd = restTokens.indexOf("--");
    args = dd !== -1 ? restTokens.slice(dd + 1) : restTokens;
    // Drop flags; keep positional targets (e.g. "npm test test/auth.test.js").
    const positional = positionalTokens(args);
    if (flagTarget) return { targeted: true, target: flagTarget };
    if (positional.length) return { targeted: true, target: positional[0] };
    return { targeted: false, target: null };
  }

  // node --test [...]
  if (/\bnode\s+--test\b/.test(cmd)) {
    const idx = tokens.indexOf("--test");
    const after = idx >= 0 ? tokens.slice(idx + 1) : [];
    const positional = positionalTokens(after);
    if (after.some((t) => /^--test-name-pattern\b/.test(t))) {
      return { targeted: true, target: scopingFlagTarget(after) || "--test-name-pattern" };
    }
    if (positional.length) return { targeted: true, target: positional[0] };
    return { targeted: false, target: null };
  }

  // pytest
  if (/\bpytest\b/.test(cmd)) {
    const idx = tokens.findIndex((t) => /(?:^|\/)pytest$/.test(t) || t === "pytest");
    const after = idx >= 0 ? tokens.slice(idx + 1) : [];
    if (flagTarget) return { targeted: true, target: flagTarget };
    const positional = positionalTokens(after);
    if (positional.length) return { targeted: true, target: positional[0] };
    return { targeted: false, target: null };
  }

  // jest / vitest / mocha direct invocation
  const runnerIdx = tokens.findIndex((t) => /(?:^|\/)(jest|vitest|mocha)$/.test(t));
  if (runnerIdx >= 0) {
    let after = tokens.slice(runnerIdx + 1);
    if (after[0] === "run") after = after.slice(1);
    if (JS_TEST_FLAG_RE.test(cmd)) return { targeted: true, target: flagTarget || "name filter" };
    const positional = positionalTokens(after).filter((t) => t !== "run");
    if (positional.length) return { targeted: true, target: positional[0] };
    return { targeted: false, target: null };
  }

  // go test
  const goIdx = tokens.indexOf("test");
  if (goIdx >= 0 && tokens[0] === "go") {
    const after = tokens.slice(goIdx + 1);
    const runIdx = after.findIndex((t) => t === "-run" || t.startsWith("-run="));
    if (runIdx !== -1) {
      const t = after[runIdx];
      const target = t.includes("=") ? t : `${t}${after[runIdx + 1] ? ` ${after[runIdx + 1]}` : ""}`;
      return { targeted: true, target };
    }
    const positional = positionalTokens(after).filter((t) => !/^(?:\.|\.\.\.|\.\/\.\.\.)$/.test(t));
    if (positional.length) return { targeted: true, target: positional[0] };
    return { targeted: false, target: null };
  }

  // cargo test
  if (tokens[0] === "cargo" && tokens[1] === "test") {
    const after = tokens.slice(2);
    if (after.some((t) => /^(?:-p|--package|--test|--lib|--bin|--example|--doc)\b/.test(t))) {
      return { targeted: true, target: scopingFlagTarget(after) || after.find((t) => /^-/.test(t)) };
    }
    const positional = positionalTokens(after);
    if (positional.length) return { targeted: true, target: positional[0] };
    return { targeted: false, target: null };
  }

  // dotnet test / swift test / mix test / deno test / bats
  const runner = tokens.findIndex((t) => /^(?:dotnet|swift|mix|deno|bats|bun)$/.test(t));
  if (runner >= 0) {
    const after = tokens.slice(runner + 1);
    const afterTest = after[0] === "test" ? after.slice(1) : after;
    if (runningFilterFlag(afterTest)) return { targeted: true, target: scopingFlagTarget(afterTest) || "filter" };
    const positional = positionalTokens(afterTest);
    if (positional.length) return { targeted: true, target: positional[0] };
  }

  // make test / ctest / tox / nox / turbo / nx / sbt / playwright / cypress / rspec: full unless filtered
  if (flagTarget) return { targeted: true, target: flagTarget };
  return { targeted: false, target: null };
}

function runningFilterFlag(tokens) {
  return tokens.some((t) => /^--(?:filter|test-name-pattern|grep)\b/.test(t) || /^-(?:t|g)$/.test(t));
}

function toInt(v) {
  return v == null ? null : Number(v);
}

/** Parse pass/fail/total counts from the output of common test runners. */
export function parseTestOutput(raw) {
  const text = stripAnsi(raw);
  const result = { passed: null, failed: null, total: null };

  // node:test (TAP and spec reporters): "# tests 12 / # pass 10 / # fail 2" or "ℹ tests 12"
  const totalM = text.match(/^[\s]*[#ℹi]?\s*tests?\s+(\d+)\s*$/im);
  const passM = text.match(/^[\s]*[#ℹi]?\s*pass\s+(\d+)\s*$/im);
  const failM = text.match(/^[\s]*[#ℹi]?\s*fail\s+(\d+)\s*$/im);
  if (totalM || passM || failM) {
    result.total = toInt(totalM?.[1]);
    result.passed = toInt(passM?.[1]);
    result.failed = failM ? toInt(failM[1]) : result.passed != null && result.total != null ? Math.max(0, result.total - result.passed) : null;
    return result;
  }

  // Jest: "Tests:       1 failed, 29 passed, 30 total"
  // Vitest: "Tests  1 failed | 29 passed (30)"
  const jestLine = text.match(/^\s*Tests:\s*(.+)$/im);
  if (jestLine) {
    const line = jestLine[1];
    const p = line.match(/(\d+)\s+passed/);
    const f = line.match(/(\d+)\s+failed/);
    const t = line.match(/(\d+)\s+total/);
    const s = line.match(/(\d+)\s+skipped/);
    if (p || f || t) {
      result.passed = toInt(p?.[1]) ?? 0;
      result.failed = toInt(f?.[1]) ?? 0;
      result.total = toInt(t?.[1]) ?? (result.passed != null && result.failed != null ? result.passed + result.failed + (toInt(s?.[1]) ?? 0) : null);
      return result;
    }
  }
  const vitestLine = text.match(/^\s*Tests\s+(.+)$/im);
  if (vitestLine && /passed/.test(vitestLine[1])) {
    const line = vitestLine[1];
    const p = line.match(/(\d+)\s+passed/);
    const f = line.match(/(\d+)\s+failed/);
    const t = line.match(/\((\d+)\)/);
    if (p || f) {
      result.passed = toInt(p?.[1]) ?? 0;
      result.failed = toInt(f?.[1]) ?? 0;
      result.total = toInt(t?.[1]) ?? result.passed + result.failed;
      return result;
    }
  }

  // Mocha: "  12 passing (20ms) / 1 failing"
  const mochaP = text.match(/^\s*(\d+)\s+passing\b/im);
  const mochaF = text.match(/^\s*(\d+)\s+failing\b/im);
  if (mochaP || mochaF) {
    result.passed = toInt(mochaP?.[1]) ?? 0;
    result.failed = toInt(mochaF?.[1]) ?? 0;
    result.total = result.passed + result.failed;
    return result;
  }

  // Pytest: "30 passed, 2 failed in 0.5s" / "1 error"
  if (/=+.*\b(?:passed|failed|error|errors)\b.*=+/i.test(text) || /\b(?:passed|failed)\b.*\bin\s+\d+(?:\.\d+)?s\b/i.test(text)) {
    const p = text.match(/(\d+)\s+passed/);
    const f = text.match(/(\d+)\s+failed/);
    const e = text.match(/(\d+)\s+errors?\b/);
    if (p || f || e) {
      result.passed = toInt(p?.[1]) ?? 0;
      result.failed = (toInt(f?.[1]) ?? 0) + (toInt(e?.[1]) ?? 0);
      result.total = result.passed + result.failed;
      return result;
    }
  }

  // Go: "--- FAIL: TestX" with no numeric summary
  if (/---\s+FAIL:/.test(text)) {
    result.failed = 1;
    return result;
  }
  // go test ok lines only — no test count available
  return result;
}

export function expandCommands(commands) {
  const runs = [];
  for (const c of commands || []) {
    const parts = splitCommandChain(c.command);
    const list = parts.length ? parts : [c.command];
    for (const part of list) {
      const kind = classifyKind(part);
      if (!kind) continue;
      const { targeted, target } = detectTargeted(part, kind);
      const counts = kind === "test" ? parseTestOutput(c.output) : { passed: null, failed: null, total: null };
      runs.push({
        kind,
        command: part.trim(),
        rawCommand: c.command,
        exitCode: c.exitCode == null ? null : c.exitCode,
        output: c.output || "",
        counts,
        targeted,
        target,
        seq: c.seq ?? 0,
        resultSeq: c.resultSeq ?? c.seq ?? 0,
        ts: c.ts || null,
        source: "session",
      });
    }
  }
  return runs;
}

/** Detect the repo's test command and run it. Used by `--run-tests`. */
export function runTestCommand(cwd, opts = {}) {
  let command = null;
  try {
    const pkgPath = path.join(cwd, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      const t = pkg?.scripts?.test;
      if (typeof t === "string" && t.trim() && !/no test specified/i.test(t)) command = "npm test";
    }
  } catch {
    // ignore malformed package.json
  }
  if (!command) {
    if (fs.existsSync(path.join(cwd, "go.mod"))) command = "go test ./...";
    else if (fs.existsSync(path.join(cwd, "Cargo.toml"))) command = "cargo test";
    else if (
      fs.existsSync(path.join(cwd, "pytest.ini")) ||
      fs.existsSync(path.join(cwd, "conftest.py")) ||
      (fs.existsSync(path.join(cwd, "pyproject.toml")) && /\[tool\.pytest/i.test(safeRead(path.join(cwd, "pyproject.toml"))))
    ) {
      command = "pytest -q";
    } else {
      command = findPythonTests(cwd);
    }
  }
  if (!command) return null;
  const res = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: opts.timeoutMs || 300000,
    env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
  });
  const output = `${res.stdout || ""}\n${res.stderr || ""}`.trim();
  const exitCode = typeof res.status === "number" ? res.status : 1;
  const counts = parseTestOutput(output);
  return {
    kind: "test",
    command,
    rawCommand: command,
    exitCode,
    output,
    counts,
    targeted: false,
    target: null,
    seq: Number.MAX_SAFE_INTEGER,
    resultSeq: Number.MAX_SAFE_INTEGER,
    ts: null,
    source: "doneproof",
  };
}

function safeRead(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function findPythonTests(cwd, depth = 0) {
  if (depth > 3) return null;
  let entries;
  try {
    entries = fs.readdirSync(cwd, { withFileTypes: true });
  } catch {
    return null;
  }
  let hasTestDir = false;
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name === ".git") continue;
    const full = path.join(cwd, ent.name);
    if (ent.isFile() && /^test_.+\.py$|_test\.py$/.test(ent.name)) return "pytest -q";
    if (ent.isDirectory() && /^(tests?|spec)$/i.test(ent.name)) hasTestDir = true;
    if (ent.isDirectory() && findPythonTests(full, depth + 1)) return "pytest -q";
  }
  return hasTestDir ? "pytest -q" : null;
}
