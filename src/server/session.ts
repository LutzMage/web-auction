import type { IncomingHttpHeaders } from "node:http";

/**
 * Asks Auth.js (our own /api/auth/session) who owns the handshake's cookie, so session logic lives in one place.
 * Through an HTTPS tunnel the session cookie is the `__Secure-` one: Auth.js picks the name from the request's
 * protocol, so the tunnel's x-forwarded-proto (and host) go along, or it would look for the plain cookie.
 */
// shortcut: one local HTTP call per socket connection; decode the session cookie directly if connects get hot.
export async function sessionUser(headers: IncomingHttpHeaders, port: number): Promise<{ id: string; name: string } | null> {
  const forwarded: Record<string, string> = { cookie: headers.cookie ?? "" };
  for (const name of ["x-forwarded-proto", "x-forwarded-host"]) {
    const value = headers[name];
    if (typeof value === "string") forwarded[name] = value;
  }
  const res = await fetch(`http://localhost:${port}/api/auth/session`, { headers: forwarded });
  const session = await res.json();
  return session?.user ?? null;
}
