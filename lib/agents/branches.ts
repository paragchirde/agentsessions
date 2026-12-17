import type { SessionSummary } from "./types";

// Where a session's work happened, for the list and the details pane.
// Client-safe.
type Places = Pick<SessionSummary, "gitBranch" | "branches" | "worktrees">;

export type BranchSummary = {
  latest: string | null; // the branch to show, or the worktree when no branch was named
  kind: "branch" | "worktree" | null;
  others: string[]; // every other branch and worktree the session touched
};

export function branchSummary(s: Places): BranchSummary {
  const latest = s.gitBranch ?? s.worktrees.at(-1) ?? null;
  const kind = s.gitBranch ? "branch" : latest ? "worktree" : null;
  const others = [...new Set([...s.branches, ...s.worktrees])].filter((n) => n !== latest);
  return { latest, kind, others };
}
