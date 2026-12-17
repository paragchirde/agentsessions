import { createClaudeAdapter } from "./claude";
import { createCodexAdapter } from "./codex";
import { createOpenclawAdapter } from "./openclaw";
import { createOpencodeAdapter } from "./opencode";
import type { AgentAdapter, SessionSummary } from "./types";

export * from "./types";

// Every agent whose sessions the app can browse. Adding an agent means adding
// its adapter here; nothing outside lib/agents should need to change.
export function defaultAdapters(): AgentAdapter[] {
  return [
    createClaudeAdapter(),
    createCodexAdapter(),
    createOpencodeAdapter(),
    createOpenclawAdapter(),
  ];
}

// First and latest prompts are previews: the list shows one line and the
// details pane a few. Some "prompts" are whole pasted files or injected
// instructions (Codex sessions reach 225,000 characters), and every session
// is sent to the browser, so uncapped previews can make the Sessions page
// tens of MB that never finishes loading.
export const PROMPT_PREVIEW_CAP = 2_000;

function preview(text: string | null): string | null {
  return text && text.length > PROMPT_PREVIEW_CAP ? `${text.slice(0, PROMPT_PREVIEW_CAP).trimEnd()}…` : text;
}

function withPromptPreviews(s: SessionSummary): SessionSummary {
  const firstPrompt = preview(s.firstPrompt);
  const lastPrompt = preview(s.lastPrompt);
  return firstPrompt === s.firstPrompt && lastPrompt === s.lastPrompt ? s : { ...s, firstPrompt, lastPrompt };
}

export async function listAllSessions(
  adapters: AgentAdapter[] = defaultAdapters(),
): Promise<SessionSummary[]> {
  // One broken agent shouldn't hide every other agent's sessions.
  const results = await Promise.all(
    adapters.map((a) => a.listSessions().catch(() => [] as SessionSummary[])),
  );
  // Newest first; ties (e.g. files checked out together) break by id so the
  // order never depends on filesystem timing.
  return results
    .flat()
    .map(withPromptPreviews)
    .sort((a, b) => b.modifiedAt - a.modifiedAt || a.agent.localeCompare(b.agent) || a.id.localeCompare(b.id));
}
