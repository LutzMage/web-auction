import { NextRequest } from "next/server";
import { handlers } from "@/auth";

/**
 * The request on the host the browser used. A custom server gives route handlers a URL on localhost:<port>
 * whatever the Host, and Auth.js builds every URL it sends back (form actions, redirects, the callback-url
 * cookie) from it: through a tunnel a phone would post to its own localhost. Same rule as Auth.js's
 * createActionURL (x-forwarded-host, else Host), so these routes and the server-side signIn() agree. AUTH_URL,
 * when set, still overrides it inside next-auth, and Auth.js's trustHost check still refuses untrusted hosts.
 */
export function withPublicHost(req: NextRequest): NextRequest {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const url = new URL(req.url);
  // Its origin only: a Host carrying a path or junk can't change the path Auth.js routes on.
  const publicUrl = host ? URL.parse(`${url.protocol}//${host}`) : null;
  if (!publicUrl) return req;
  return new NextRequest(new URL(url.pathname + url.search, publicUrl.origin), req);
}

export const GET = (req: NextRequest) => handlers.GET(withPublicHost(req));
export const POST = (req: NextRequest) => handlers.POST(withPublicHost(req));
