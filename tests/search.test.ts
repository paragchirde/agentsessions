// Message search: query parsing and matching (pure), each adapter's message
// reader against fixtures/home, and the loopback guard on the API route.
import { describe, expect, it } from "vitest";
import type { SessionMessages } from "@/lib/agents";
import { canStreamZstd } from "@/lib/agents/lines";
import { isLoopbackHost } from "@/lib/http/local";
import { excerpt, highlight, matchSessions, parseQuery, searchable } from "@/lib/search/match";
import { searchMessages } from "@/lib/search/messages";
import { fixtureAdapters } from "./helpers";

const msg = (role: "user" | "assistant", text: string) => ({ role, text, at: null });

describe("parseQuery", () => {
  it("lower-cases words, keeps quoted phrases whole and drops repeats", () => {
    expect(parseQuery('Fix  "Login Bug" fix now')).toEqual(["fix", "login bug", "now"]);
  });

  it("needs three characters before searching messages", () => {
    expect(searchable("ab")).toBe(false);
    expect(searchable("  ab  ")).toBe(false);
    expect(searchable("abc")).toBe(true);
    expect(searchable('""   ')).toBe(false);
  });
});

describe("matchSessions", () => {
  const sessions: SessionMessages[] = [
    { agent: "claude", id: "a", messages: [msg("user", "Fix the login bug"), msg("assistant", "The bug is in auth.ts")] },
    { agent: "codex", id: "b", messages: [msg("user", "Fix the build"), msg("assistant", "Done")] },
  ];

  it("matches a session when every term appears in some message", () => {
    expect(matchSessions(sessions, ["login", "auth"]).map((h) => h.id)).toEqual(["a"]);
    expect(matchSessions(sessions, ["fix"]).map((h) => h.id)).toEqual(["a", "b"]);
    expect(matchSessions(sessions, ["login", "build"])).toEqual([]);
  });

  it("counts matching messages and orders snippets by position", () => {
    const [hit] = matchSessions(sessions, ["bug"]);
    expect(hit.matches).toBe(2);
    expect(hit.snippets.map((s) => s.role)).toEqual(["user", "assistant"]);
  });

  it("prefers the messages that contain the most terms for snippets", () => {
    const s: SessionMessages = {
      agent: "claude",
      id: "c",
      messages: [msg("user", "alpha"), msg("user", "beta"), msg("assistant", "alpha and beta")],
    };
    const [hit] = matchSessions([s], ["alpha", "beta"], { maxSnippets: 1 });
    expect(hit.snippets[0].text).toBe("alpha and beta");
  });

  it("cuts long messages to an excerpt around the first match", () => {
    const text = `${"x".repeat(500)} needle ${"y".repeat(500)}`;
    const s = excerpt(msg("assistant", text), text.toLowerCase(), ["needle"]);
    expect(s.text).toContain("needle");
    expect(s.text.length).toBeLessThan(260);
    expect(s.before && s.after).toBe(true);
  });
});

describe("highlight", () => {
  it("marks every occurrence of every term, case-insensitively", () => {
    expect(highlight("Bug fix: the BUG", ["bug"])).toEqual([
      { text: "Bug", match: true },
      { text: " fix: the ", match: false },
      { text: "BUG", match: true },
    ]);
  });

  it("leaves text unmarked rather than mark the wrong letters", () => {
    // "İ" lower-cases to two characters, which would shift every mark after it
    expect(highlight("İstanbul bug", ["bug"])).toEqual([{ text: "İstanbul bug", match: false }]);
  });
});

describe("searchMessages over fixtures/home", () => {
  const search = (q: string) => searchMessages(q, { adapters: fixtureAdapters() });
  const ids = async (q: string) => (await search(q)).hits.map((h) => `${h.agent}:${h.id}`).sort();

  it("finds prompts and replies in every agent", async () => {
    expect(await ids("login bug")).toEqual(["claude:11111111-1111-4111-8111-111111111111"]);
    expect(await ids("auth code")).toEqual(["claude:11111111-1111-4111-8111-111111111111"]);
    expect(await ids("build script")).toEqual(["codex:0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee"]);
    expect(await ids("tagged")).toEqual(["codex:0199bbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb"]);
    if (canStreamZstd) expect(await ids("summarize the readme")).toEqual(["codex:0199cccc-cccc-7ccc-8ccc-cccccccccccc"]);
    expect(await ids("flaky")).toEqual(["opencode:ses_fixtureAAAA"]);
    expect(await ids("remind me")).toEqual(["openclaw:77777777-7777-4777-8777-777777777777"]);
  });

  it("leaves out injected context, tool output, subagent traffic and hidden sessions", async () => {
    expect(await ids("ignore me")).toEqual([]); // <system-reminder>
    expect(await ids("environment_context")).toEqual([]);
    expect(await ids("/tmp/other-app")).toEqual([]);
    expect(await ids("file contents")).toEqual([]); // tool_result
    expect(await ids("subagent inline")).toEqual([]); // isSidechain
    expect(await ids("injected")).toEqual([]); // OpenCode synthetic part
    expect(await ids("different approach")).toEqual([]); // archived OpenCode session
  });

  it("reports which agents it searched", async () => {
    const r = await search("login");
    expect(r.searchedAgents).toEqual(["claude", "codex", "opencode", "openclaw"]);
    expect(r.sessionsSearched).toBeGreaterThan(0);
    expect(r.truncated).toBe(false);
  });

  it("does nothing for queries too short to search", async () => {
    expect((await search("lo")).hits).toEqual([]);
  });
});

describe("isLoopbackHost", () => {
  it("accepts loopback names with or without a port", () => {
    for (const h of ["127.0.0.1:4317", "localhost:3000", "[::1]:4317", "127.0.0.1"]) expect(isLoopbackHost(h)).toBe(true);
  });

  it("refuses other names, which is how a DNS-rebinding page arrives", () => {
    for (const h of ["evil.example:4317", "192.168.1.5:3000", "", null]) expect(isLoopbackHost(h)).toBe(false);
  });
});
