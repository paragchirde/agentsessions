// The app only serves 127.0.0.1, but a page on another site can still reach
// it through DNS rebinding (its own hostname re-pointed at 127.0.0.1). Such a
// request carries that site's name in Host, so routes that return transcript
// text answer only when Host is a loopback name.
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLoopbackHost(host: string | null): boolean {
  if (!host) return false;
  try {
    return LOOPBACK.has(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}
