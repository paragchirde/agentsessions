// One value per server process, shared by every route.
//
// Next.js can bundle each route (the Sessions page, Analytics, an API route)
// with its own copy of a server module, so a plain module-level Map is a
// separate cache per route: opening Analytics after Sessions read every
// session log again. Values kept here live on globalThis instead, so the
// first page to read a log saves the read for all the others.
export function processSingleton<T>(name: string, create: () => T): T {
  const key = Symbol.for(`agentsessions.${name}`);
  const store = globalThis as Record<symbol, unknown>;
  if (!(key in store)) store[key] = create();
  return store[key] as T;
}
