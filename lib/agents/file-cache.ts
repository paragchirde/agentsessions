import { promises as fs } from "node:fs";
import { processSingleton } from "../process-cache";

// Memoizes a per-file parse on (mtime, size), so a page load only re-reads
// session files that changed since the last one. Lives for the server
// process; entries for deleted files are dropped on the next lookup.
export type CachedFile<T> = { value: T; mtimeMs: number; size: number };

type Shared<T> = { source: string; entries: Map<string, CachedFile<T>> };

// A named cache is shared by every route in the server process (see
// processSingleton). Its entries are dropped when the parser's source changes,
// so editing a parser in development never serves results from the old one.
export function createFileCache<T>(parse: (filePath: string) => Promise<T>, name?: string) {
  let entries = new Map<string, CachedFile<T>>();
  if (name) {
    const source = parse.toString();
    const shared = processSingleton<Shared<T>>(`fileCache.${name}`, () => ({ source, entries }));
    if (shared.source !== source) {
      shared.source = source;
      shared.entries = entries;
    }
    entries = shared.entries;
  }

  async function get(filePath: string): Promise<CachedFile<T> | null> {
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      entries.delete(filePath);
      return null;
    }
    const hit = entries.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;

    const entry = { value: await parse(filePath), mtimeMs: stat.mtimeMs, size: stat.size };
    entries.set(filePath, entry);
    return entry;
  }

  return { get, size: () => entries.size };
}
