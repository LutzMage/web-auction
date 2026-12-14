import { afterEach, expect, test, vi } from "vitest";
import { sessionUser } from "./session";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(body: unknown) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("asks Auth.js with the handshake's cookie and forwarded protocol and host, so it reads the __Secure- cookie over a tunnel", async () => {
  const fetch = stubFetch({ user: { id: "u1", name: "Ana" } });
  const user = await sessionUser(
    { cookie: "__Secure-authjs.session-token=abc", "x-forwarded-proto": "https", "x-forwarded-host": "a-b.trycloudflare.com" },
    3000,
  );
  expect(user).toEqual({ id: "u1", name: "Ana" });
  expect(fetch).toHaveBeenCalledWith("http://localhost:3000/api/auth/session", {
    headers: { cookie: "__Secure-authjs.session-token=abc", "x-forwarded-proto": "https", "x-forwarded-host": "a-b.trycloudflare.com" },
  });
});

test("sends only the cookie when nothing was forwarded, and null without a session", async () => {
  const fetch = stubFetch(null);
  expect(await sessionUser({}, 3000)).toBeNull();
  expect(fetch).toHaveBeenCalledWith("http://localhost:3000/api/auth/session", { headers: { cookie: "" } });
});
