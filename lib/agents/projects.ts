import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { processSingleton } from "../process-cache";

// Which project a session's folder belongs to, and what to call it.
//
// A session's cwd is often not the project's own folder: agents run in
// worktrees (crm2/.claude/worktrees/audit-213), in subfolders of a repo, or in
// generated folders (Codex mirrors a ChatGPT project as
// ~/.codex/.chatgpt-projects/g-p-6aace8566f…). Grouping and naming by the raw
// cwd splits one project into many groups with unreadable names. The cwd is
// still kept as the session's projectPath, because resume must cd into it.

export type ProjectIdentity = {
  root: string; // folder the project's sessions are grouped under
  name: string; // what the UI calls it
};

const SEP = String.raw`[\\/]`;
const CHATGPT_PROJECT = new RegExp(String.raw`^(.*${SEP}\.chatgpt-projects${SEP}g-p-[^\\/]+)`);
const CLAUDE_WORKTREE = new RegExp(String.raw`^(.*?)${SEP}\.claude${SEP}worktrees${SEP}([^\\/]+)`);
const GIT_WORKTREE_DIR = new RegExp(String.raw`^(.*?)${SEP}\.git${SEP}worktrees${SEP}`);
// Codex writes the project's name into the mirror's AGENTS.md:
//   This directory is a local mirror of the ChatGPT project “PK”.
const CHATGPT_NAME = /ChatGPT project\s+[“"]([^”"\n]{1,120})[”"]/;

// The worktree a cwd is in, by name, when it follows Claude Code's layout.
// Works from the path alone, so it holds for worktrees since deleted.
export function claudeWorktreeName(cwd: string): string | null {
  return cwd.match(CLAUDE_WORKTREE)?.[2] ?? null;
}

function basename(p: string): string {
  return path.basename(p) || p;
}

async function readText(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, "utf8");
  } catch {
    return null;
  }
}

async function chatgptProjectName(root: string): Promise<string | null> {
  const text = await readText(path.join(root, "AGENTS.md"));
  return text?.match(CHATGPT_NAME)?.[1]?.trim() || null;
}

// The repo a folder is in: the nearest .git above it. A linked worktree's
// .git is a file pointing into the main repo's .git/worktrees, so it resolves
// to the main repo. Never climbs to the home folder or above: a dotfiles repo
// in ~ would otherwise swallow every project.
async function gitRoot(cwd: string, home: string): Promise<string | null> {
  const start = path.resolve(cwd);
  let dir = start;
  for (let i = 0; i < 40; i++) {
    const parent = path.dirname(dir);
    if (dir !== start && (dir === home || parent === dir)) return null;
    const dotGit = path.join(dir, ".git");
    let stat;
    try {
      stat = await fs.stat(dotGit);
    } catch {
      stat = null;
    }
    if (stat?.isDirectory()) return dir;
    if (stat?.isFile()) {
      const gitdir = (await readText(dotGit))?.match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
      const main = gitdir && path.resolve(dir, gitdir).match(GIT_WORKTREE_DIR)?.[1];
      return main || dir;
    }
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

async function resolve(cwd: string, home: string): Promise<ProjectIdentity> {
  const chatgpt = cwd.match(CHATGPT_PROJECT)?.[1];
  if (chatgpt) return { root: chatgpt, name: (await chatgptProjectName(chatgpt)) ?? basename(chatgpt) };

  // Claude Code worktrees live inside the repo they were made from.
  const start = cwd.match(CLAUDE_WORKTREE)?.[1] ?? cwd;
  const root = (await gitRoot(start, home)) ?? start;
  return { root, name: basename(root) };
}

// Sessions share a handful of folders, so each is looked up once per server
// process, shared by every route.
const cache = processSingleton("projects", () => new Map<string, Promise<ProjectIdentity>>());

export function identifyProject(cwd: string, home: string = os.homedir()): Promise<ProjectIdentity> {
  const key = `${home}\u0000${cwd}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = resolve(cwd, home).catch(() => ({ root: cwd, name: basename(cwd) }));
    cache.set(key, hit);
  }
  return hit;
}
