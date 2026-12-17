// Server side of message search: reads every searchable agent's messages
// (cached per file by the adapters) and matches them against a query.
import { defaultAdapters, type AgentAdapter, type AgentId } from "@/lib/agents";
import { matchSessions, parseQuery, searchable, type MessageHit } from "./match";

export type MessageSearchResult = {
  query: string;
  hits: MessageHit[];
  searchedAgents: AgentId[]; // agents whose messages were read
  sessionsSearched: number;
  truncated: boolean; // more sessions matched than `limit`
};

export const DEFAULT_HIT_LIMIT = 1000;

export async function searchMessages(
  query: string,
  { adapters = defaultAdapters(), limit = DEFAULT_HIT_LIMIT }: { adapters?: AgentAdapter[]; limit?: number } = {},
): Promise<MessageSearchResult> {
  const empty = { query, hits: [], searchedAgents: [], sessionsSearched: 0, truncated: false };
  if (!searchable(query)) return empty;
  const terms = parseQuery(query);

  const searchableAdapters = adapters.filter((a) => a.listMessages);
  // One broken agent shouldn't fail the whole search.
  const lists = await Promise.all(searchableAdapters.map((a) => a.listMessages!().catch(() => [])));
  const sessions = lists.flat();
  const hits = matchSessions(sessions, terms);
  return {
    query,
    hits: hits.slice(0, limit),
    searchedAgents: searchableAdapters.map((a) => a.id),
    sessionsSearched: sessions.length,
    truncated: hits.length > limit,
  };
}
