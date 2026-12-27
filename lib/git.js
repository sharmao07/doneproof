import { execFileSync } from "node:child_process";

function runGit(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 8000,
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function isGitRepo(cwd) {
  try {
    return runGit(cwd, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch {
    return false;
  }
}

/** Raw `git status --porcelain -uall` output, or null when cwd is not a git repo. */
export function gitStatusPorcelain(cwd) {
  try {
    return runGit(cwd, ["status", "--porcelain", "-uall"]);
  } catch {
    return null;
  }
}

export function parsePorcelain(out) {
  const files = [];
  for (const line of String(out || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let p = line.slice(3);
    if (p.includes(" -> ")) p = p.split(" -> ").pop();
    p = p.replace(/^"|"$/g, "");
    if (p) files.push(p.replace(/\\/g, "/"));
  }
  return files;
}

/** Changed files in the working tree (staged + unstaged + untracked), or null outside git. */
export function changedFiles(cwd) {
  const out = gitStatusPorcelain(cwd);
  return out == null ? null : parsePorcelain(out);
}
