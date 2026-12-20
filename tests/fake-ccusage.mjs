// Stand-in for the ccusage binary, for testing the wrapper's failure
// handling. Behavior is picked with FAKE_CCUSAGE_MODE.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "ccusage");
const args = process.argv.slice(2);
const mode = process.env.FAKE_CCUSAGE_MODE ?? "ok";

if (args.includes("--version")) {
  process.stdout.write(`ccusage ${process.env.FAKE_CCUSAGE_VERSION ?? "20.1.3"}\n`);
  process.exit(0);
}

switch (mode) {
  case "ok":
    process.stdout.write(readFileSync(path.join(fixtures, args[0] === "daily" ? "daily.json" : args[0] === "blocks" ? "blocks.json" : "session.json")));
    break;
  case "echo": {
    // A valid report whose one session id records how we were invoked.
    const period = `telemetry=${process.env.CCUSAGE_TELEMETRY_DISABLED} dnt=${process.env.DO_NOT_TRACK} args=${args.join(" ")}`;
    const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
    process.stdout.write(
      JSON.stringify({
        session: [{ agent: "claude", period, ...zero, totalTokens: 0, totalCost: 0, modelBreakdowns: [] }],
        totals: { ...zero, totalTokens: 0, totalCost: 0 },
      }),
    );
    break;
  }
  case "exit":
    process.stderr.write("boom: something failed\n");
    process.exit(2);
    break;
  case "missing-native":
    process.stderr.write('Missing optional native package "@ccusage/ccusage-linux-x64@20.1.3"\n');
    process.exit(1);
    break;
  case "bad-json":
    process.stdout.write("WARN pricing fetch failed\n{not json");
    break;
  case "bad-shape":
    process.stdout.write(JSON.stringify({ sessions: [], totals: {} }));
    break;
  case "hang":
    setTimeout(() => {}, 60_000);
    break;
}
