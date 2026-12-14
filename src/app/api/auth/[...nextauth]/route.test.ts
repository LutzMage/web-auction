import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";

const handlers = vi.hoisted(() => ({ GET: vi.fn(async (req: Request) => new Response(req.url)), POST: vi.fn(async (req: Request) => new Response(await req.text())) }));
vi.mock("@/auth", () => ({ handlers }));
const { GET, POST, withPublicHost } = await import("./route");

// What a custom server hands the route handler: Next's own host and port, whatever host the browser used.
const nextUrl = "https://localhost:3000/api/auth/signin?callbackUrl=%2Frooms";

test("rebuilds the URL on the Host header, keeping protocol, path and query", () => {
  const req = new NextRequest(nextUrl, { headers: { host: "phone.example.test" } });
  expect(withPublicHost(req).url).toBe("https://phone.example.test/api/auth/signin?callbackUrl=%2Frooms");
  // Only the origin is taken from the header: a path in it doesn't reach Auth.js's routing.
  const sneaky = new NextRequest(nextUrl, { headers: { host: "phone.example.test/api/auth/signout?" } });
  expect(withPublicHost(sneaky).url).toBe("https://phone.example.test/api/auth/signin?callbackUrl=%2Frooms");
});

test("x-forwarded-host wins over Host, as in Auth.js's createActionURL", () => {
  const req = new NextRequest(nextUrl, { headers: { host: "localhost:3000", "x-forwarded-host": "a-b.trycloudflare.com" } });
  expect(withPublicHost(req).url).toBe("https://a-b.trycloudflare.com/api/auth/signin?callbackUrl=%2Frooms");
});

test("GET and POST hand Auth.js the rebuilt request, the POST with its form body", async () => {
  const headers = { "x-forwarded-host": "a-b.trycloudflare.com", "content-type": "application/x-www-form-urlencoded" };
  expect(await (await GET(new NextRequest(nextUrl, { headers }))).text()).toBe(
    "https://a-b.trycloudflare.com/api/auth/signin?callbackUrl=%2Frooms",
  );
  const post = new NextRequest("https://localhost:3000/api/auth/callback/credentials", { method: "POST", headers, body: "name=Tester&csrfToken=x" });
  expect(await (await POST(post)).text()).toBe("name=Tester&csrfToken=x");
  expect(handlers.POST.mock.calls[0][0].url).toBe("https://a-b.trycloudflare.com/api/auth/callback/credentials");
});
