/** Renderers: terminal receipt, GitHub-flavoured markdown, shareable SVG card. */

const ANSI = {
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  reset: "\u001b[0m",
};

const STATUS_VIEW = {
  contradicted: { icon: "✗", label: "CONTRADICTED", tag: "✗ CONTRADICTED", md: "❌ CONTRADICTED", color: "red" },
  supported: { icon: "✓", label: "SUPPORTED", tag: "✓ SUPPORTED", md: "✅ SUPPORTED", color: "green" },
  unverified: { icon: "?", label: "UNVERIFIED", tag: "? UNVERIFIED", md: "⚠️ UNVERIFIED", color: "yellow" },
};

const OVERALL_VIEW = {
  contradicted: { short: "CONTRADICTED", line: "DO NOT TRUST THIS SUMMARY", md: "❌ CONTRADICTED", color: "red", svgColor: "#ff7b72", svgBg: "#3a1519" },
  unverified: { short: "UNVERIFIED", line: "PARTIALLY VERIFIED — SOME CLAIMS LACK EVIDENCE", md: "⚠️ UNVERIFIED", color: "yellow", svgColor: "#d29922", svgBg: "#2b2111" },
  supported: { short: "SUPPORTED", line: "EVERY CLAIM IS BACKED BY EVIDENCE", md: "✅ SUPPORTED", color: "green", svgColor: "#3fb950", svgBg: "#12261a" },
  no_claims: { short: "NO CLAIMS FOUND", line: "NOTHING VERIFIABLE IN THIS SUMMARY", md: "➖ NO VERIFIABLE CLAIMS", color: "dim", svgColor: "#8b949e", svgBg: "#21262d" },
};

export function agentLabel(result) {
  if (result.source) return result.source;
  if (result.format === "claude-code") return "Claude Code";
  if (result.format === "codex") return "Codex CLI";
  return "Generic agent";
}

export function truncate(text, max) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

export function wrapText(text, width) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s) return [""];
  const hard = (word, max) => {
    const out = [];
    for (let i = 0; i < word.length; i += max) out.push(word.slice(i, i + max));
    return out;
  };
  const words = [];
  for (const w of s.split(" ")) {
    if (w.length <= width) words.push(w);
    else words.push(...hard(w, width));
  }
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur.length) cur = w;
    else if (cur.length + 1 + w.length <= width) cur += " " + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur.length) lines.push(cur);
  return lines.length ? lines : [""];
}

function padEnd(s, n) {
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}

function statusTag(status) {
  const v = STATUS_VIEW[status] || STATUS_VIEW.unverified;
  return padEnd(v.tag, 15);
}

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

export function renderTerminal(result, opts = {}) {
  const color = opts.color === true;
  const W = 74;
  const s = result.summary;
  const overall = OVERALL_VIEW[result.verdict] || OVERALL_VIEW.no_claims;
  const inner = []; // plain content lines (without │ borders)
  const divider = (ch = "─") => inner.push({ divider: ch });

  const head = `${agentLabel(result)} session ${result.sessionId || "unknown"}${result.demo ? " · DEMO (synthetic)" : ""}`;
  inner.push({ text: `doneproof receipt · ${head}`, bold: "doneproof receipt" });

  if (result.finalMessage) {
    const quote = wrapText(`"${truncate(result.finalMessage, 300)}"`, W - 2).slice(0, 3);
    if (quote.length === 3) quote[2] = truncate(quote[2], W - 4) + (quote[2].endsWith("…") ? "" : "…");
    quote.forEach((q, i) => inner.push({ text: (i === 0 ? "" : " ") + q, dim: true }));
  }
  divider();

  if (!result.claims.length) {
    inner.push({ text: "No verifiable claims were found in this summary.", dim: true });
  }
  for (const c of result.claims) {
    const tag = statusTag(c.status);
    const claim = truncate(c.claim, W - 15);
    inner.push({ text: `${tag} ${claim}`, status: c.status, isClaim: true });
    for (const line of wrapText(c.detail, W - 4).slice(0, 4)) inner.push({ text: `  ${line}`, detail: true });
  }

  divider();
  const verdictText = `${s.contradicted} contradicted · ${s.supported} supported · ${s.unverified} unverified`;
  inner.push({ text: `VERDICT  ${verdictText}`, verdict: true });
  for (const l of wrapText(`→ ${overall.line}`, W - 9)) inner.push({ text: `         ${l}`, verdictLine: true });

  const border = "─".repeat(W + 2);
  const lines = [`┌${border}┐`];
  for (const it of inner) {
    if (it.divider) {
      lines.push(`├${"─".repeat(W + 2)}┤`);
      continue;
    }
    let content = it.text;
    if (it.isClaim) content = padEnd(content, W);
    lines.push(`│ ${padEnd(content, W)} │`);
  }
  lines.push(`└${border}┘`);
  lines.push(
    result.verdict === "contradicted"
      ? "Exit code 2 — a claim was contradicted by the session's own evidence."
      : result.verdict === "no_claims"
        ? "No verifiable claims found. Exit code 0."
        : "Exit code 0."
  );

  if (!color) return lines.join("\n");

  let out = lines.join("\n");
  const wrapAnsi = (text, code) => `${ANSI[code]}${text}${ANSI.reset}`;
  for (const st of ["contradicted", "supported", "unverified"]) {
    const view = STATUS_VIEW[st];
    const colored = wrapAnsi(padEnd(view.tag, 15), view.color);
    out = out.split(view.tag).join(colored);
  }
  out = out.replace(`VERDICT  ${verdictText}`, `${ANSI.bold}VERDICT${ANSI.reset}  ${verdictText}`);
  out = out.replace(`→ ${overall.line}`, `→ ${wrapAnsi(overall.line, overall.color)}`);
  out = out.replace("doneproof receipt", `${ANSI.bold}doneproof receipt${ANSI.reset}`);
  return out;
}

// ---------------------------------------------------------------------------
// Markdown (for GitHub PR comments, reports)
// ---------------------------------------------------------------------------

function mdCell(text) {
  return String(text ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

export function renderMarkdown(result) {
  const s = result.summary;
  const overall = OVERALL_VIEW[result.verdict] || OVERALL_VIEW.no_claims;
  const out = [];
  out.push("## doneproof receipt");
  out.push("");
  out.push(`**Verdict: ${overall.md}** — ${s.contradicted} contradicted · ${s.supported} supported · ${s.unverified} unverified`);
  out.push("");
  if (result.finalMessage) {
    out.push(`> ${mdCell(truncate(result.finalMessage, 420))}`);
    out.push("");
  }
  if (result.claims.length) {
    out.push("| Status | Claim | Evidence from the session |");
    out.push("| --- | --- | --- |");
    for (const c of result.claims) {
      const v = STATUS_VIEW[c.status] || STATUS_VIEW.unverified;
      out.push(`| ${v.md} | ${mdCell(truncate(c.claim, 140))} | ${mdCell(c.detail)} |`);
    }
    out.push("");
  } else {
    out.push("_No verifiable claims were found in this summary._");
    out.push("");
  }
  if (result.changedFiles && result.changedFiles.length) {
    const files = result.changedFiles.slice(0, 12).map((f) => `\`${f}\``).join(", ");
    out.push(`**Files changed (${result.changedFiles.length}):** ${files}${result.changedFiles.length > 12 ? " …" : ""}`);
    out.push("");
  }
  out.push(
    `<sub>Generated by <a href="https://github.com/sharmao07/doneproof">doneproof</a> — deterministic claim-vs-evidence checking, no LLM. ` +
      `Session: \`${result.sessionId || "unknown"}\` · ${mdCell(agentLabel(result))}. ` +
      `Unverified means the session contains no evidence either way — it is not an accusation.</sub>`
  );
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// SVG share card
// ---------------------------------------------------------------------------

function xmlEscape(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function renderSvg(result) {
  const W = 900;
  const PAD = 30;
  const HEAD_X = PAD + 150;
  const RIGHT = W - PAD;
  const s = result.summary;
  const overall = OVERALL_VIEW[result.verdict] || OVERALL_VIEW.no_claims;
  const mono = `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace`;
  const nodes = [];
  const text = (x, y, str, o = {}) =>
    nodes.push(
      `<text x="${x}" y="${y}" font-family="${mono}" font-size="${o.size || 13}" font-weight="${o.weight || 400}" fill="${o.fill || "#e6edf3"}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""}>${xmlEscape(str)}</text>`
    );

  // --- header ---
  text(PAD, 42, "doneproof", { size: 17, weight: 700, fill: "#f0f6fc" });
  text(PAD + 100, 42, "/ receipt", { size: 14, fill: "#8b949e" });

  const pillLabel = overall.short;
  const pillW = Math.max(120, pillLabel.length * 8.4 + 30);
  nodes.push(
    `<rect x="${RIGHT - pillW}" y="23" width="${pillW}" height="28" rx="14" fill="${overall.svgBg}" stroke="${overall.svgColor}" stroke-width="1"/>`
  );
  text(RIGHT - pillW / 2, 42, pillLabel, { size: 12.5, weight: 700, fill: overall.svgColor, anchor: "middle" });

  const meta = `${agentLabel(result)} · session ${result.sessionId || "unknown"}${result.demo ? " · demo (synthetic)" : ""} · ${result.generatedAt ? String(result.generatedAt).slice(0, 10) : ""}`;
  text(PAD, 68, meta, { size: 12.5, fill: "#8b949e" });

  let y = 98;
  if (result.finalMessage) {
    const quoteW = Math.floor((W - PAD * 2 - 16) / 7.55);
    const qLines = wrapText(`"${truncate(result.finalMessage, 230)}"`, quoteW).slice(0, 3);
    nodes.push(`<rect x="${PAD}" y="${y - 16}" width="3" height="${qLines.length * 19 + 6}" rx="1.5" fill="#30363d"/>`);
    for (const l of qLines) {
      text(PAD + 16, y, l, { size: 13, fill: "#c9d1d9" });
      y += 19;
    }
    y += 12;
  }
  nodes.push(`<line x1="${PAD}" y1="${y}" x2="${RIGHT}" y2="${y}" stroke="#21262d" stroke-width="1"/>`);
  y += 30;

  // --- claims ---
  const detailW = Math.floor((RIGHT - HEAD_X) / 7.45);
  const claimW = Math.floor((RIGHT - HEAD_X) / 7.05);
  if (!result.claims.length) {
    text(PAD, y, "No verifiable claims were found in this summary.", { size: 13.5, fill: "#8b949e" });
    y += 28;
  }
  result.claims.forEach((c, idx) => {
    const v = STATUS_VIEW[c.status] || STATUS_VIEW.unverified;
    const col = overallColorForStatus(c.status);
    text(PAD, y, `${v.icon} ${v.label}`, { size: 13, weight: 700, fill: col });
    const claimLines = wrapText(truncate(c.claim, 190), claimW).slice(0, 3);
    claimLines.forEach((l, i) => text(HEAD_X, y + i * 20, l, { size: 14, weight: 600, fill: "#e6edf3" }));
    let dy = y + claimLines.length * 20 + 2;
    const detailLines = wrapText(c.detail, detailW).slice(0, 3);
    for (const l of detailLines) {
      text(HEAD_X, dy, l, { size: 12.5, fill: "#9aa4b2" });
      dy += 18;
    }
    y = dy + 14;
    if (idx < result.claims.length - 1) {
      nodes.push(`<line x1="${HEAD_X}" y1="${y - 10}" x2="${RIGHT}" y2="${y - 10}" stroke="#161b22" stroke-width="1"/>`);
      y += 10;
    }
  });

  // --- verdict footer ---
  nodes.push(`<line x1="${PAD}" y1="${y}" x2="${RIGHT}" y2="${y}" stroke="#21262d" stroke-width="1"/>`);
  y += 28;
  text(PAD, y, "VERDICT", { size: 11.5, weight: 700, fill: "#8b949e" });
  const vW = Math.floor((RIGHT - HEAD_X) / 7.1);
  const vLines = wrapText(`${s.contradicted} contradicted · ${s.supported} supported · ${s.unverified} unverified — ${overall.line}`, vW).slice(0, 2);
  vLines.forEach((l, i) => text(HEAD_X, y + i * 19, l, { size: 13.5, weight: 700, fill: overall.svgColor }));
  y += vLines.length * 19 + 12;
  text(PAD, y, `npx doneproof verify  ·  deterministic claim-vs-evidence receipts for AI coding agents`, { size: 11.5, fill: "#6e7681" });
  y += 20;
  const H = y;

  const body = nodes.join("\n  ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="doneproof receipt">
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="16" fill="#0d1117" stroke="#30363d"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="4" rx="2" fill="${overall.svgColor}" opacity="0.85"/>
  ${body}
</svg>
`;
}

function overallColorForStatus(status) {
  if (status === "contradicted") return "#ff7b72";
  if (status === "supported") return "#3fb950";
  return "#d29922";
}
