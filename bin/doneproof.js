#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { demoRecords } from "../lib/demo.js";
import {
  encodeClaudeProjectDir,
  findLatestSessionForCwd,
  findSessions,
  loadSession,
  parseClaude,
  sameDir,
} from "../lib/transcripts.js";
import { verifySession } from "../lib/verify.js";
import { renderMarkdown, renderSvg, renderTerminal, truncate } from "../lib/receipt.js";
import { auditSessions, renderAuditMarkdown } from "../lib/audit.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"));
const SKILL_SRC = path.resolve(__dirname, "..", "skill", "SKILL.md");

const BOOLEAN_FLAGS = new Set([
  "json",
  "run-tests",
  "no-git",
  "no-color",
  "color",
  "quiet",
  "here",
  "force",
  "help",
  "version",
]);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") {
      flags.help = true;
    } else if (a === "-v") {
      flags.version = true;
    } else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      let key;
      let val;
      if (eq !== -1) {
        key = a.slice(2, eq);
        val = a.slice(eq + 1);
      } else {
        key = a.slice(2);
      }
      if (val !== undefined) {
        flags[key] = val;
      } else if (BOOLEAN_FLAGS.has(key) || argv[i + 1] === undefined || argv[i + 1].startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = argv[++i];
      }
    } else {
      positionals.push(a);
    }
  }
  return { command: positionals[0] ?? "help", positionals: positionals.slice(1), flags };
}

function fail(message, code = 1) {
  console.error(`doneproof: ${message}`);
  process.exit(code);
}

function wantColor(flags) {
  if (flags["no-color"] || flags.color === false) return false;
  if (process.env.NO_COLOR) return false;
  return Boolean(process.stdout.isTTY);
}

function printReport(result, flags, { allowFiles = true } = {}) {
  if (flags.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else if (!flags.quiet) {
    process.stdout.write(renderTerminal(result, { color: wantColor(flags) }) + "\n");
  }
  if (allowFiles) {
    if (flags.md) {
      fs.mkdirSync(path.dirname(path.resolve(flags.md)), { recursive: true });
      fs.writeFileSync(path.resolve(flags.md), renderMarkdown(result));
      if (!flags.quiet && !flags.json) console.log(`Markdown receipt written to ${path.resolve(flags.md)}`);
    }
    if (flags.svg) {
      fs.mkdirSync(path.dirname(path.resolve(flags.svg)), { recursive: true });
      fs.writeFileSync(path.resolve(flags.svg), renderSvg(result));
      if (!flags.quiet && !flags.json) console.log(`SVG receipt written to ${path.resolve(flags.svg)}`);
    }
  }
}

function exitCodeFor(result, flags) {
  const failOn = flags["fail-on"] || "contradicted";
  if (failOn === "none") return 0;
  if (result.summary.contradicted > 0) return 2;
  if (failOn === "any" && result.summary.unverified > 0) return 2;
  return 0;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function cmdDemo(flags) {
  const session = parseClaude(demoRecords(), { file: null });
  session.demo = true;
  session.source = "Claude Code (demo)";
  const result = verifySession(session, { cwd: session.cwd, useGit: false });
  printReport(result, flags);
  return 0;
}

function cmdVerify(positionals, flags) {
  const cwd = path.resolve(flags.cwd || process.cwd());
  let file = positionals[0] || flags.session;
  if (file === "latest") file = null;

  let claimText;
  if (typeof flags.claim === "string") claimText = flags.claim;
  else if (typeof flags["claim-file"] === "string") {
    try {
      claimText = fs.readFileSync(path.resolve(flags["claim-file"]), "utf8");
    } catch (err) {
      fail(`could not read --claim-file: ${err.message}`);
    }
  }

  let session = null;
  if (file) {
    try {
      session = loadSession(file, { cwd });
    } catch (err) {
      fail(err.message);
    }
  } else {
    session = findLatestSessionForCwd(cwd);
  }

  if (!session) {
    if (claimText === undefined) {
      fail(
        `no recent agent session found for ${cwd}.\n` +
          `  - Looked in ~/.claude/projects and ~/.codex/sessions\n` +
          `  - Pass a transcript path explicitly, or point --cwd at the repo the agent worked in\n` +
          `  - Or verify a written claim directly: doneproof verify --claim "All tests pass."\n` +
          `  - Try \`doneproof demo\` to see what a receipt looks like`
      );
    }
    // Claim-only mode: no transcript, evidence comes from the git tree and optional --run-tests.
    session = {
      format: "generic",
      source: "claim-only",
      sessionId: null,
      cwd,
      file: null,
      finalMessage: "",
      edits: [],
      commands: [],
    };
  }

  const result = verifySession(session, {
    cwd,
    claimText,
    runTests: Boolean(flags["run-tests"]),
    useGit: !flags["no-git"],
  });
  printReport(result, flags);
  return exitCodeFor(result, flags);
}

function cmdList(flags) {
  const cwd = path.resolve(flags.cwd || process.cwd());
  const limit = Math.max(1, Number(flags.limit) || 10);
  const encoded = encodeClaudeProjectDir(cwd);
  const all = findSessions(os.homedir());
  const rows = [];
  for (const c of all) {
    if (rows.length >= limit) break;
    if (flags.here && c.format === "claude-code" && path.basename(path.dirname(c.file)) !== encoded) {
      // Codex sessions are matched after parsing; Claude ones can be filtered cheaply.
      continue;
    }
    if (c.size > 30 * 1024 * 1024) continue;
    try {
      const s = loadSession(c.file);
      const here = Boolean(s.cwd && sameDir(s.cwd, cwd));
      if (flags.here && !here) continue;
      rows.push({
        file: c.file,
        date: new Date(c.mtimeMs).toISOString().slice(0, 16).replace("T", " "),
        format: s.format,
        sessionId: s.sessionId || path.basename(c.file, ".jsonl").slice(0, 8),
        cwd: s.cwd || "",
        here,
        summary: truncate((s.finalMessage || "").replace(/\s+/g, " "), 80),
      });
    } catch {
      // skip unreadable transcript
    }
  }
  if (flags.json) {
    process.stdout.write(JSON.stringify(rows, null, 2) + "\n");
    return 0;
  }
  if (!rows.length) {
    console.log("No agent sessions found in ~/.claude/projects or ~/.codex/sessions.");
    return 0;
  }
  console.log("DATE              AGENT         SESSION   DIRECTORY                 SUMMARY");
  for (const r of rows) {
    const dir = truncate(r.cwd || "-", 25);
    console.log(
      `${r.date}  ${r.format.padEnd(12)}  ${String(r.sessionId).slice(0, 8).padEnd(8)}  ${dir.padEnd(25)} ${r.here ? "* " : "  "}${r.summary}`
    );
  }
  console.log("\n* = ran in the current directory. Verify one with: doneproof verify <file>");
  return 0;
}

function parseSinceMs(value) {
  if (!value) return null;
  const m = String(value).trim().match(/^(\d+)\s*([hdwmy])$/i);
  if (m) {
    const n = Number(m[1]);
    const unit = { h: 3600e3, d: 86400e3, w: 7 * 86400e3, m: 30 * 86400e3, y: 365 * 86400e3 }[m[2].toLowerCase()];
    return Date.now() - n * unit;
  }
  const t = Date.parse(value);
  return Number.isNaN(t) ? NaN : t;
}

function walkJsonlFiles(dir, out, depth = 0) {
  if (depth > 8) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "subagents" || ent.name === "node_modules" || ent.name === ".git") continue;
      walkJsonlFiles(full, out, depth + 1);
    } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
      try {
        out.push({ file: full, mtimeMs: fs.statSync(full).mtimeMs, size: fs.statSync(full).size });
      } catch {
        // ignore
      }
    }
  }
}

function cmdAudit(flags) {
  const sinceMs = parseSinceMs(flags.since);
  if (Number.isNaN(sinceMs)) fail(`invalid --since value: ${flags.since} (try 7d, 24h, 6w, or an ISO date)`);
  const limit = flags.limit != null ? Math.max(1, Number(flags.limit) || 300) : 300;
  const maxBytes = (Number(flags["max-mb"]) || 25) * 1024 * 1024;

  let candidates;
  if (flags.dir) {
    candidates = [];
    walkJsonlFiles(path.resolve(flags.dir), candidates);
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  } else {
    candidates = findSessions(os.homedir());
  }

  const items = [];
  let filesSkipped = 0;
  for (const c of candidates) {
    if (items.length >= limit) break;
    if (sinceMs != null && c.mtimeMs < sinceMs) continue;
    if (c.size > maxBytes) {
      filesSkipped++;
      continue;
    }
    try {
      const session = loadSession(c.file);
      session.mtimeMs = c.mtimeMs;
      items.push({ session, mtimeMs: c.mtimeMs });
    } catch {
      filesSkipped++;
    }
  }

  const report = auditSessions(items);
  report.filesSkipped = filesSkipped;

  if (flags.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else if (flags.out) {
    const outPath = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, renderAuditMarkdown(report));
    console.log(`Agent Honesty Report written to ${outPath}`);
    console.log(
      `Scanned ${report.sessionsScanned} sessions · ${report.sessionsWithClaims} with claims · ` +
        `${report.rates.sessionsWithContradictionPct}% had a contradicted claim`
    );
  } else {
    process.stdout.write(renderAuditMarkdown(report));
  }
  return 0;
}

function cmdInit(flags) {
  const skillRoot = flags["skill-dir"]
    ? path.resolve(flags["skill-dir"])
    : path.join(os.homedir(), ".agents", "skills");
  const dest = path.join(skillRoot, "doneproof", "SKILL.md");
  if (fs.existsSync(dest) && !flags.force) {
    console.log(`SKILL.md already exists at ${dest} (use --force to overwrite)`);
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(SKILL_SRC, dest);
    console.log(`Installed doneproof skill: ${dest}`);
  }
  console.log("");
  console.log("Next steps:");
  console.log("  1. Tell your agent: \"Before you say done, run the doneproof skill and fix anything it flags.\"");
  console.log("  2. Or add this line to your AGENTS.md / CLAUDE.md:");
  console.log('     Before claiming work is done, run `npx doneproof verify --claim "<your final summary>"` and fix any CONTRADICTED claim.');
  console.log("  3. Claude Code users: install into ~/.claude/skills with `doneproof init --skill-dir ~/.claude/skills`.");
  return 0;
}

function helpText() {
  return `doneproof v${PKG.version} — Your agent said "done". Show the receipt.

Deterministic claim-vs-evidence checker for AI coding sessions (Claude Code, Codex CLI, generic).
No LLM, no API keys, no network. It reads the session transcript + git tree, extracts the
agent's verifiable claims, and checks each one against what actually happened.

USAGE
  doneproof demo [--json] [--svg FILE] [--md FILE] [--no-color]
  doneproof verify [TRANSCRIPT] [options]
  doneproof list [--here] [--limit N] [--json]
  doneproof audit [--since 30d] [--limit N] [--dir PATH] [--json] [--out FILE]
  doneproof init [--skill-dir PATH] [--force]
  doneproof --version | --help

VERIFY OPTIONS
  --claim TEXT         verify this text instead of the session's final message
                       (works without a transcript too — evidence is git + --run-tests)
  --claim-file FILE    read the claim text from a file
  --run-tests          run the repo's test command when the session lacks a full test run
  --no-git             ignore the working tree; use only transcript file edits
  --cwd DIR            repository directory for diff/scope checks (default: current dir)
  --json               machine-readable output
  --md FILE            also write a GitHub-flavoured markdown receipt
  --svg FILE           also write a shareable SVG receipt card
  --quiet              suppress the terminal receipt
  --fail-on MODE       contradicted (default) | any | none
  --no-color           disable ANSI colors

EXAMPLES
  npx doneproof demo
      See a receipt for a built-in synthetic session (no setup, no data needed).

  npx doneproof verify
      Find the latest Claude Code / Codex session for the current repo and check its final message.

  npx doneproof verify --claim "All 308 tests pass and I only touched src/auth.js" --run-tests
      Check a claim from somewhere else; run the repo's tests if the session has no full run.

  npx doneproof audit --since 30d --out report.md
      Generate a local "Agent Honesty Report" across your recent sessions.

EXIT CODES
  0  no contradicted claim (or --fail-on none)
  2  at least one claim was contradicted by the session's own evidence
  1  usage / input error

Claims checked: tests pass (with counts / full-suite scope), build passes, lint clean,
typecheck passes, "only touched X", "no other files changed", "tests untouched",
"working tree is clean". Anything the session has no evidence for is UNVERIFIED, never
counted as contradicted.
`;
}

// ---------------------------------------------------------------------------

const { command, positionals, flags } = parseArgs(process.argv.slice(2));

if (flags.version || command === "version") {
  console.log(PKG.version);
  process.exit(0);
}
if (flags.help || command === "help") {
  process.stdout.write(helpText());
  process.exit(0);
}

let code = 0;
switch (command) {
  case "demo":
    code = cmdDemo(flags);
    break;
  case "verify":
    code = cmdVerify(positionals, flags);
    break;
  case "list":
    code = cmdList(flags);
    break;
  case "audit":
    code = cmdAudit(flags);
    break;
  case "init":
    code = cmdInit(flags);
    break;
  default:
    console.error(`doneproof: unknown command "${command}"\n`);
    process.stderr.write(helpText());
    code = 1;
}
process.exit(code);
