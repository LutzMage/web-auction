import { type Browser, type Page, expect, test } from "@playwright/test";

// Its own file: launch options can't change inside a describe, and this one needs a browser that can't connect.
// Chromium is told to use no direct network path, as on a network that blocks them, so no pair of browsers can connect.

async function newPlayer(browser: Browser, baseURL: string | undefined, name: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, permissions: ["camera", "microphone"] });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in as a guest" }).click();
  await page.getByLabel("Nickname").fill(name);
  await page.getByRole("button", { name: "Sign in with Guest" }).click();
  await expect(page.getByText(`Signed in as ${name}`)).toBeVisible();
  return page;
}

async function room(browser: Browser, baseURL: string | undefined, names: string[]) {
  const pages = await Promise.all(names.map((n) => newPlayer(browser, baseURL, n)));
  const [host, ...others] = pages;
  await host.getByRole("button", { name: "Create a room" }).click();
  await expect(host).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  const code = (await host.getByTestId("room-code").innerText()).trim();
  for (const p of others) {
    await p.getByLabel("Join with a code").fill(code);
    await p.getByRole("button", { name: "Join", exact: true }).click();
    await expect(p).toHaveURL(`/rooms/${code}`);
  }
  await expect(host.getByRole("listitem")).toHaveCount(names.length);
  return pages;
}


// Chromium told to use no direct network path: no pair of browsers can connect, as on a network that blocks them.
test.use({
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
    },
  });

test.describe("a connection that can't be made", () => {
  test("the other player's tile says so, and the page keeps trying without breaking chat", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const [host, guest] = await room(browser, baseURL, ["Hosty", "Guesty"]);
    const tile = (p: Page, name: string) => p.getByRole("listitem").filter({ hasText: name });
    const line = "Can't connect to their video and sound";

    await expect(tile(host, "Guesty").getByText(line)).toBeVisible({ timeout: 30_000 });
    await expect(tile(guest, "Hosty").getByText(line)).toBeVisible();
    // Your own tile never says it.
    await expect(tile(host, "Hosty").getByText(line)).toHaveCount(0);
    // Everything else works.
    await guest.getByRole("textbox", { name: "Message" }).fill("can you read me");
    await guest.getByRole("button", { name: "Send" }).click();
    await expect(host.getByRole("log", { name: "Chat messages" })).toContainText("can you read me");

    for (const p of [host, guest]) await p.context().close();
  });
});
