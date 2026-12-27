import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const SHELL_TOOLS = new Set([
  "bash",
  "shell",
  "shell_command",
  "exec",
  "exec_command",
  "local_shell",
  "local_shell_call",
  "container.exec",
  "run_command",
  "terminal",
  "execute_command",
  "command",
  "sh",
]);

const EDIT_TOOLS = new Set([
  "edit",
  "write",
  "multiedit",
  "notebookedit",
  "edit_file",
  "write_file",
  "create_file",
  "str_replace_editor",
  "replace_file_content",
  "apply_patch",
  "patch",
]);

const PATCH_TOOLS = new Set(["apply_patch", "patch"]);

export function claudeProjectsDir(home = os.homedir()) {
  return path.join(home, ".claude", "projects");
}

export function codexSessionsDir(home = os.homedir()) {
  return path.join(home, ".codex", "sessions");
}

export function encodeClaudeProjectDir(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, "-");
}

export function readJsonl(file) {
  const raw = fs.readFileSync(file, "utf8");
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      // Tolerate torn/partial lines — session files are written live.
    }
  }
  return out;
}

export function detectFormat(records) {
  for (const rec of records) {
    if (!rec || typeof rec !== "object") continue;
    if (rec.type === "session_meta") return "codex";
    if (rec.type === "response_item" && rec.payload) return "codex";
    if (rec.type === "meta" || rec.type === "tool_use" || rec.type === "tool_result") return "generic";
    if (rec.type === "edit" && (rec.path || rec.file)) return "generic";
    if ((rec.type === "assistant" || rec.type === "user") && rec.message && typeof rec.message === "object") {
      return "claude-code";
    }
    if (rec.type === "assistant" && typeof rec.text === "string") return "generic";
  }
  return "generic";
}

function stringifyContent(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        if (typeof b === "string") return b;
        if (!b || typeof b !== "object") return "";
        if (typeof b.text === "string") return b.text;
        if (typeof b.content === "string") return b.content;
        if (Array.isArray(b.content)) return stringifyContent(b.content);
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof content === "object") {
    if (typeof content.text === "string") return content.text;
    if (typeof content.content === "string") return content.content;
    try {
      return JSON.stringify(content);
    } catch {
      return "";
    }
  }
  return String(content);
}

function extractCommandFromInput(input) {
  if (!input) return null;
  if (typeof input === "string") return input;
  if (typeof input !== "object") return null;
  const raw = input.command ?? input.cmd ?? input.script ?? input.argv;
  if (Array.isArray(raw)) {
    const parts = raw.map(String);
    // ["bash", "-lc", "npm test"] -> "npm test"
    if (parts.length === 3 && /^(?:ba|z|da)?sh$/i.test(parts[0]) && /^-[lc]+$/i.test(parts[1])) {
      return parts[2];
    }
    return parts.join(" ");
  }
  if (typeof raw === "string") return raw;
  const rawCmd = input.command_line ?? input.commandLine;
  if (typeof rawCmd === "string") return rawCmd;
  return null;
}

function parsePatchPaths(text) {
  const paths = [];
  if (typeof text !== "string") return paths;
  const re = /^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/gm;
  let m;
  while ((m = re.exec(text))) paths.push(m[1]);
  if (!paths.length) {
    const re2 = /^\+\+\+\s+(?:b\/)?(.+?)\s*$/gm;
    while ((m = re2.exec(text))) {
      if (m[1] !== "/dev/null") paths.push(m[1]);
    }
  }
  return paths;
}

function extractEditPaths(name, input) {
  const lower = String(name || "").toLowerCase();
  if (!EDIT_TOOLS.has(lower)) return [];
  if (PATCH_TOOLS.has(lower)) {
    if (typeof input === "string") return parsePatchPaths(input);
    if (input && typeof input === "object") {
      const txt = input.input ?? input.patch ?? input.diff ?? input.content ?? "";
      if (txt) return parsePatchPaths(String(txt));
    }
    return [];
  }
  if (input && typeof input === "object") {
    const p = input.file_path ?? input.path ?? input.notebook_path ?? input.target_file ?? input.filePath;
    if (typeof p === "string" && p) return [p];
  }
  return [];
}

function exitFromOutput(output, isError, format) {
  const text = String(output || "");
  // Codex "exec" scripts wrap their result as "Script completed" / "Script failed" instead of an exit code.
  if (/^\s*Script failed\b/i.test(text) || /\bScript error:/i.test(text.slice(0, 400))) return 1;
  const m = text.match(/(?:^|\n)[^\n]{0,20}?(?:exit(?:ed)?(?:\s+with)?\s+(?:code|status)|Process exited with code|Exit code)\s*:?\s*(\d+)/i);
  if (m) return Number(m[1]);
  // Codex wait/write_stdin results are a single-line JSON object with exit_code.
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") && /"exit_code"\s*:\s*\d+/.test(trimmed) && /"output"\s*:/.test(trimmed)) {
    const codes = [...trimmed.matchAll(/"exit_code"\s*:\s*(\d+)/g)].map((x) => Number(x[1]));
    if (codes.length) return codes.find((n) => n !== 0) ?? 0;
  }
  if (isError) return 1;
  // Claude Code shell results omit an exit line when the command succeeded.
  return format === "claude-code" ? 0 : null;
}

/** Read a JS string literal ("…", '…' or `…`) starting at `start`. */
function readJsStringLiteral(text, start) {
  const q = text[start];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  let out = "";
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      const nx = text[i + 1];
      i++;
      if (nx === "n") out += "\n";
      else if (nx === "t") out += "\t";
      else if (nx === "r") out += "\r";
      else if (nx === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) {
        out += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16));
        i += 4;
      } else if (nx === "\n") {
        // line continuation
      } else out += nx ?? "";
      continue;
    }
    if (ch === q) return { value: out, end: i + 1 };
    out += ch;
  }
  return null;
}

/**
 * Codex desktop/CLI "exec" custom tools are small JS scripts that call
 * tools.exec_command({...}) and tools.apply_patch(patch). Pull out both.
 */
function extractExecScript(script) {
  const commands = [];
  const patches = [];
  const reCmd = /tools\.exec_command\(\s*(\{[\s\S]*?\})\s*\)/g;
  let m;
  while ((m = reCmd.exec(script))) {
    try {
      const args = JSON.parse(m[1]);
      if (args && typeof args.cmd === "string") {
        commands.push({ command: args.cmd, workdir: typeof args.workdir === "string" ? args.workdir : null });
      }
    } catch {
      // Non-JSON arguments: ignore this call.
    }
  }
  const rePatch = /tools\.apply_patch\(\s*/g;
  while ((m = rePatch.exec(script))) {
    let p = m.index + m[0].length;
    while (p < script.length && /\s/.test(script[p])) p++;
    let lit = null;
    if (script[p] === '"' || script[p] === "'" || script[p] === "`") {
      lit = readJsStringLiteral(script, p);
    } else {
      const idm = script.slice(p).match(/^[A-Za-z_$][\w$]*/);
      if (idm) {
        const varName = idm[0];
        const esc = varName.replace(/\$/g, "\\$");
        const assign = new RegExp(`(?:const|let|var)\\s+${esc}\\s*=\\s*`).exec(script);
        if (assign) lit = readJsStringLiteral(script, assign.index + assign[0].length);
      }
    }
    if (lit && lit.value.includes("*** Begin Patch")) patches.push(lit.value);
  }
  return { commands, patches };
}

function patchFailed(output) {
  const text = String(output || "");
  return /(?:apply_patch[^\n]*(?:failed|error)|verification failed|error:|failed to|does not exist|invalid patch|patch failed)/i.test(text);
}

export function toRelPath(p, cwd) {
  if (!p || typeof p !== "string") return "";
  let s = p.replace(/\\/g, "/").trim();
  if (!s) return "";
  if (cwd) {
    const base = String(cwd).replace(/\\/g, "/").replace(/\/+$/, "");
    if (s.startsWith(base + "/")) s = s.slice(base.length + 1);
    else if (s === base) s = ".";
  }
  if (s.startsWith("./")) s = s.slice(2);
  return s;
}

function finalizeEvents(events, meta) {
  const pendingCmds = new Map();
  const pendingEdits = new Map();
  const committedEdits = [];
  const commands = [];
  let lastResultSeq = -1;
  let cwd = meta.cwd || null;
  let sessionId = meta.sessionId || null;
  let startedAt = meta.startedAt || null;
  let endedAt = meta.endedAt || null;

  const ordered = events.slice().sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  for (const ev of ordered) {
    if (!ev) continue;
    if (ev.cwd && !cwd) cwd = ev.cwd;
    if (ev.ts) {
      if (!startedAt) startedAt = ev.ts;
      endedAt = ev.ts;
    }
    if (ev.type === "tool_use") {
      const id = ev.id || `call-${ev.seq}`;
      let command = ev.command ?? null;
      if (!command && SHELL_TOOLS.has(String(ev.name || "").toLowerCase())) {
        command = extractCommandFromInput(ev.input);
      }
      if (!command && ev.input && typeof ev.input === "object" && typeof ev.input._shellCommand === "string") {
        command = ev.input._shellCommand;
      }
      if (command) {
        pendingCmds.set(id, { command: String(command), seq: ev.seq, ts: ev.ts, tool: ev.name || "shell" });
      }
      const paths = ev.editPaths || extractEditPaths(ev.name, ev.input);
      if (paths.length) {
        pendingEdits.set(
          id,
          paths.map((p) => ({ path: p, seq: ev.seq, ts: ev.ts, tool: ev.name || "edit" }))
        );
      }
    } else if (ev.type === "tool_result") {
      lastResultSeq = ev.seq;
      const pc = pendingCmds.get(ev.id);
      if (pc) {
        pendingCmds.delete(ev.id);
        commands.push({
          command: pc.command,
          exitCode: ev.explicitExit != null ? ev.explicitExit : exitFromOutput(ev.output, ev.isError, meta.format),
          output: String(ev.output || ""),
          seq: pc.seq,
          resultSeq: ev.seq,
          ts: pc.ts,
          tool: pc.tool,
        });
      }
      const pe = pendingEdits.get(ev.id);
      if (pe) {
        pendingEdits.delete(ev.id);
        const failed = ev.isError || (pe.some((e) => PATCH_TOOLS.has(String(e.tool).toLowerCase())) && patchFailed(ev.output));
        if (!failed) committedEdits.push(...pe);
      }
    } else if (ev.type === "edit") {
      if (ev.path) {
        committedEdits.push({ path: ev.path, seq: ev.seq, ts: ev.ts, tool: ev.tool || "edit" });
      }
    }
  }

  // Tool calls that never got a result (crashed session, generic partial logs).
  for (const pc of pendingCmds.values()) {
    commands.push({ command: pc.command, exitCode: null, output: "", seq: pc.seq, resultSeq: null, ts: pc.ts, tool: pc.tool });
  }
  for (const pe of pendingEdits.values()) committedEdits.push(...pe);

  commands.sort((a, b) => a.seq - b.seq);
  committedEdits.sort((a, b) => a.seq - b.seq);

  const texts = events.filter((e) => e.type === "assistant_text" && typeof e.text === "string" && e.text.trim());
  const latestTurn = texts.filter((e) => e.seq > lastResultSeq);
  const pool = latestTurn.length ? latestTurn : texts;
  const finalMessage = pool.length ? pool.map((e) => e.text.trim()).join("\n\n") : "";

  const edits = [];
  const seen = new Set();
  for (const e of committedEdits) {
    const rel = toRelPath(e.path, cwd);
    const key = `${rel}|${e.seq}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edits.push({ path: rel, seq: e.seq, ts: e.ts, tool: e.tool });
  }

  return {
    format: meta.format,
    file: meta.file || null,
    sessionId: sessionId || null,
    cwd: cwd || null,
    startedAt,
    endedAt,
    finalMessage,
    edits,
    commands,
    toolCalls: events.filter((e) => e.type === "tool_use").length,
  };
}

export function parseClaude(records, meta = {}) {
  const events = [];
  const toolUses = new Map();
  let seq = 0;
  let cwd = meta.cwd || null;
  let sessionId = meta.sessionId || null;
  let startedAt = null;
  let endedAt = null;

  for (const rec of records) {
    if (!rec || typeof rec !== "object") continue;
    const ts = rec.timestamp || rec.createdAt || null;
    if (ts) {
      if (!startedAt) startedAt = ts;
      endedAt = ts;
    }
    if (rec.cwd && !cwd) cwd = rec.cwd;
    if (!sessionId && (rec.sessionId || rec.session_id)) sessionId = rec.sessionId || rec.session_id;
    const msg = rec.message;
    if (!msg || typeof msg !== "object") continue;
    const role = msg.role || rec.type;
    const content = msg.content;
    if (role === "assistant") {
      const blocks = Array.isArray(content)
        ? content
        : typeof content === "string"
          ? [{ type: "text", text: content }]
          : [];
      for (const b of blocks) {
        if (typeof b === "string") {
          if (b.trim()) events.push({ type: "assistant_text", seq: seq++, text: b, ts });
          continue;
        }
        if (!b || typeof b !== "object") continue;
        if (b.type === "text" && typeof b.text === "string") {
          if (b.text.trim()) events.push({ type: "assistant_text", seq: seq++, text: b.text, ts });
        } else if (b.type === "tool_use" || (b.name && b.input && !b.type)) {
          const id = b.id || `anon-${seq}`;
          toolUses.set(id, { name: b.name || "", input: b.input || {} });
          events.push({ type: "tool_use", seq: seq++, id, name: b.name || "", input: b.input || {}, ts });
        }
      }
    } else if (role === "user") {
      const blocks = Array.isArray(content) ? content : [];
      for (const b of blocks) {
        if (b && typeof b === "object" && b.type === "tool_result") {
          const outText = stringifyContent(b.content);
          events.push({
            type: "tool_result",
            seq: seq++,
            id: b.tool_use_id,
            isError: b.is_error === true || b.isError === true,
            output: outText,
            ts,
          });
        }
      }
    }
  }
  return finalizeEvents(events, { ...meta, format: "claude-code", cwd, sessionId, startedAt, endedAt });
}

function extractCodexText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => {
      if (typeof b === "string") return b;
      if (b && typeof b === "object" && typeof b.text === "string") return b.text;
      return "";
    })
    .filter(Boolean)
    .join("");
}

export function parseCodex(records, meta = {}) {
  const events = [];
  const callGroups = new Map(); // call_id -> [internal tool_use ids]
  const finalAnswers = [];
  let seq = 0;
  let cwd = meta.cwd || null;
  let sessionId = meta.sessionId || null;
  let startedAt = null;
  let endedAt = null;

  for (const rec of records) {
    if (!rec || typeof rec !== "object") continue;
    const ts = rec.timestamp || null;
    if (ts) {
      if (!startedAt) startedAt = ts;
      endedAt = ts;
    }
    const type = rec.type;
    const p = rec.payload || {};
    if (type === "session_meta") {
      cwd = cwd || p.cwd || null;
      sessionId = sessionId || p.id || null;
      continue;
    }
    if (type === "response_item") {
      if (p.type === "message" && p.role === "assistant") {
        const text = extractCodexText(p.content);
        if (text.trim()) {
          events.push({ type: "assistant_text", seq: seq++, text, ts, phase: p.phase || null });
          if (p.phase === "final_answer") finalAnswers.push(text);
        }
      } else if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
        const baseId = p.call_id || p.id || `call-${seq}`;
        let name = p.name || (p.type === "local_shell_call" ? "local_shell" : "");
        let input = p.input ?? p.arguments;
        let command = null;

        // Modern Codex "exec" tool: a small JS script calling tools.exec_command / tools.apply_patch.
        if (name === "exec" && typeof p.input === "string") {
          const { commands, patches } = extractExecScript(p.input);
          const ids = [];
          commands.forEach((c, i) => {
            const id = `${baseId}#${i}`;
            ids.push(id);
            events.push({ type: "tool_use", seq: seq++, id, name: "exec", input: null, command: c.command, ts });
          });
          if (patches.length) {
            const id = `${baseId}#patch`;
            ids.push(id);
            events.push({ type: "tool_use", seq: seq++, id, name: "apply_patch", input: { patch: patches.join("\n") }, command: null, ts });
          }
          if (!ids.length) {
            ids.push(baseId);
            events.push({ type: "tool_use", seq: seq++, id: baseId, name: "exec", input: null, command: null, ts });
          }
          callGroups.set(baseId, ids);
          continue;
        }

        if (p.type === "local_shell_call") {
          const cmd = p.action?.command;
          name = "local_shell";
          command = Array.isArray(cmd) ? extractCommandFromInput({ argv: cmd }) : typeof cmd === "string" ? cmd : null;
          input = p.action || {};
        } else if (typeof p.arguments === "string") {
          try {
            input = JSON.parse(p.arguments);
          } catch {
            input = p.arguments;
          }
        }
        if (!command && input && typeof input === "object") command = extractCommandFromInput(input);
        events.push({ type: "tool_use", seq: seq++, id: baseId, name, input: input ?? null, command, ts });
        callGroups.set(baseId, [baseId]);
      } else if (
        p.type === "function_call_output" ||
        p.type === "custom_tool_call_output" ||
        p.type === "local_shell_call_output"
      ) {
        const out = typeof p.output === "string" ? p.output : stringifyContent(p.output?.content ?? p.output);
        const baseId = p.call_id || p.id;
        const ids = callGroups.get(baseId) || [baseId];
        for (const id of ids) {
          events.push({ type: "tool_result", seq: seq++, id, output: out, isError: false, ts });
        }
      }
      continue;
    }
    if (type === "event_msg" && p.type === "agent_message") {
      const text = String(p.message ?? p.text ?? "");
      if (text.trim()) events.push({ type: "assistant_text", seq: seq++, text, ts });
    }
  }
  const session = finalizeEvents(events, { ...meta, format: "codex", cwd, sessionId, startedAt, endedAt });
  if (finalAnswers.length) session.finalMessage = finalAnswers[finalAnswers.length - 1].trim();
  return session;
}

/**
 * Generic transcript format (documented in README): one JSON object per line.
 * {"type":"meta","cwd":"/repo","sessionId":"abc"}
 * {"type":"assistant","text":"Done. All tests pass."}
 * {"type":"tool_use","id":"1","name":"Bash","input":{"command":"npm test"}}
 * {"type":"tool_result","id":"1","output":"...","exitCode":0}
 * {"type":"edit","path":"src/a.js"}
 */
export function parseGeneric(records, meta = {}) {
  const events = [];
  let seq = 0;
  let cwd = meta.cwd || null;
  let sessionId = meta.sessionId || null;
  let source = meta.source || null;

  for (const rec of records) {
    if (!rec || typeof rec !== "object") continue;
    const type = rec.type;
    if (type === "meta" || type === "session_meta") {
      cwd = cwd || rec.cwd || null;
      sessionId = sessionId || rec.sessionId || rec.id || null;
      source = source || rec.source || rec.agent || null;
      continue;
    }
    if (type === "assistant" || type === "message" || type === "final") {
      const text = typeof rec.text === "string" ? rec.text : stringifyContent(rec.content ?? rec.message);
      if (text && text.trim()) events.push({ type: "assistant_text", seq: seq++, text, ts: rec.timestamp || null });
    } else if (type === "tool_use" || type === "tool_call") {
      const id = rec.id || rec.call_id || `call-${seq}`;
      events.push({
        type: "tool_use",
        seq: seq++,
        id,
        name: rec.name || rec.tool || "shell",
        input: rec.input ?? rec.arguments ?? null,
        command: rec.command ?? null,
        ts: rec.timestamp || null,
      });
    } else if (type === "tool_result") {
      events.push({
        type: "tool_result",
        seq: seq++,
        id: rec.id || rec.tool_use_id || rec.call_id,
        output: stringifyContent(rec.output ?? rec.content ?? rec.result),
        isError: rec.isError === true || rec.is_error === true,
        explicitExit: rec.exitCode ?? rec.exit_code ?? null,
        ts: rec.timestamp || null,
      });
    } else if (type === "edit") {
      const p = rec.path || rec.file || rec.file_path;
      if (p) events.push({ type: "edit", seq: seq++, path: p, ts: rec.timestamp || null, tool: "edit" });
    }
  }
  const session = finalizeEvents(events, { ...meta, format: "generic", cwd, sessionId });
  session.source = source;
  return session;
}

export function loadSession(file, opts = {}) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`Transcript not found: ${file}`);
  const records = readJsonl(abs);
  const format = detectFormat(records);
  let session;
  if (format === "claude-code") session = parseClaude(records, { file: abs, ...opts });
  else if (format === "codex") session = parseCodex(records, { file: abs, ...opts });
  else session = parseGeneric(records, { file: abs, ...opts });
  if (!session.cwd && opts.cwd) session.cwd = opts.cwd;
  return session;
}

function walkJsonl(dir, out, depth = 0, skipSegments = []) {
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
      if (skipSegments.includes(ent.name)) continue;
      walkJsonl(full, out, depth + 1, skipSegments);
    } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
      try {
        const st = fs.statSync(full);
        out.push({ file: full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // ignore unreadable files
      }
    }
  }
}

export function findSessions(home = os.homedir()) {
  const out = [];
  walkJsonl(claudeProjectsDir(home), out, 0, ["subagents"]);
  for (const s of out) s.format = "claude-code";
  const codex = [];
  walkJsonl(codexSessionsDir(home), codex, 0, []);
  for (const s of codex) s.format = "codex";
  return [...out, ...codex].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function sameDir(a, b) {
  if (!a || !b) return false;
  const na = path.resolve(a).replace(/\/+$/, "");
  const nb = path.resolve(b).replace(/\/+$/, "");
  return na === nb;
}

/**
 * Find the most recent session that ran in `cwd`.
 */
export function findLatestSessionForCwd(cwd = process.cwd(), opts = {}) {
  const home = opts.home || os.homedir();
  const target = path.resolve(cwd);
  const encoded = encodeClaudeProjectDir(target);
  const candidates = findSessions(home);
  const maxBytes = opts.maxBytes || 40 * 1024 * 1024;

  // Fast path: Claude Code stores sessions under a directory named after the cwd.
  const inDir = candidates.filter(
    (c) => c.format === "claude-code" && path.basename(path.dirname(c.file)) === encoded
  );
  for (const c of inDir) {
    if (c.size > maxBytes) continue;
    try {
      const session = loadSession(c.file);
      if (!session.cwd || sameDir(session.cwd, target)) {
        if (!session.cwd) session.cwd = target;
        session.mtimeMs = c.mtimeMs;
        return session;
      }
    } catch {
      // skip unreadable transcript
    }
  }

  // Slow path: Codex (and Claude sessions written with a different directory encoding).
  let checked = 0;
  for (const c of candidates) {
    if (inDir.includes(c)) continue;
    if (checked++ >= 60) break;
    if (c.size > maxBytes) continue;
    try {
      const session = loadSession(c.file);
      if (session.cwd && sameDir(session.cwd, target)) {
        session.mtimeMs = c.mtimeMs;
        return session;
      }
    } catch {
      // skip unreadable transcript
    }
  }
  return null;
}
