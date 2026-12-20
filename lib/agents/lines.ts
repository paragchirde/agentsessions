// Streaming line reader for large transcripts. Codex rollouts reach hundreds
// of MB with single lines over 10 MB, so the search readers stream each file
// instead of loading it whole, and keep only a few files open at once.
import { createReadStream } from "node:fs";
import readline from "node:readline";
import type { Readable } from "node:stream";
import zlib from "node:zlib";

const createZstd = (zlib as unknown as { createZstdDecompress?: () => NodeJS.ReadWriteStream })
  .createZstdDecompress;

export const canStreamZstd = typeof createZstd === "function";

// Calls `onLine` for every line of a .jsonl (or .jsonl.zst) file, in order.
export async function forEachLine(filePath: string, onLine: (line: string) => void): Promise<void> {
  let input: Readable = createReadStream(filePath);
  if (filePath.endsWith(".zst")) {
    if (!createZstd) throw new Error("zstd unavailable in this Node version");
    input = input.pipe(createZstd()) as unknown as Readable;
  }
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) onLine(line);
}

// Runs `fn` over `items` with at most `limit` in flight; results keep order.
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
