// Write routes accept requests only from this app's own pages. Other sites
// can't send a JSON body to localhost without a preflight, and a foreign
// Origin is refused. An Origin of "null" (sandboxed frames, some redirects)
// or one that can't be parsed is refused, not trusted.
export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers
  try {
    return new URL(origin).host === headers.get("host");
  } catch {
    return false;
  }
}
