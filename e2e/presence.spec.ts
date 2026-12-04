import { type Browser, type Page, expect, test } from "@playwright/test";

// Same helpers as rooms.spec.ts; kept local so each spec file reads on its own.
async function newPlayer(browser: Browser, baseURL: string | undefined, name: string): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in as a guest" }).click();
  await page.getByLabel("Nickname").fill(name);
  await page.getByRole("button", { name: "Sign in with Guest" }).click();
  await expect(page.getByText(`Signed in as ${name}`)).toBeVisible();
  return page;
}

async function createRoom(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Create a room" }).click();
  await expect(page).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  return (await page.getByTestId("room-code").innerText()).trim();
}

const member = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });

test.describe("presence", () => {
  test.setTimeout(60_000);

  test("AC-02, AC-08 and AC-07: players see each other online, leaving, and away without reloading", async ({
    browser,
    baseURL,
  }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    const code = await createRoom(host);
    await expect(member(host, "Hosty")).toContainText("online");

    // AC-02: the host's page updates by itself when the guest joins, and both show as online.
    await guest.getByLabel("Join with a code").fill(code);
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(guest).toHaveURL(`/rooms/${code}`);
    await expect(host.getByRole("listitem")).toHaveCount(2);
    await expect(member(host, "Guesty")).toContainText("online");
    await expect(member(guest, "Hosty")).toContainText("online");

    // AC-07: closing the page (no Leave) turns the guest "away" for the host, who keeps the seat list.
    await guest.close();
    await expect(member(host, "Guesty")).toContainText("away", { timeout: 10_000 });
    await expect(host.getByRole("listitem")).toHaveCount(2);

    // AC-08: Leave frees the seat right away for the others.
    const third = await newPlayer(browser, baseURL, "Third");
    await third.getByLabel("Join with a code").fill(code);
    await third.getByRole("button", { name: "Join", exact: true }).click();
    await expect(member(host, "Third")).toContainText("online");
    await third.getByRole("button", { name: "Leave room" }).click();
    await expect(third).toHaveURL("/");
    await expect(member(host, "Third")).toHaveCount(0);
    await expect(host.getByRole("listitem")).toHaveCount(2);

    for (const p of [host, third]) await p.context().close();
  });

  test("AC-12 path: a dropped connection shows Reconnecting, then recovers without a reload", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    const code = await createRoom(host);
    await guest.getByLabel("Join with a code").fill(code);
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(member(guest, "Guesty")).toContainText("online");
    await expect(member(host, "Guesty")).toContainText("online");

    // A server restart makes Next.js reload the page, which would skip the reconnect code.
    // Going offline keeps the page; the marker proves it wasn't reloaded.
    await guest.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));
    await guest.context().setOffline(true);
    // Socket.IO notices a silent drop at its next ping, which can take up to ~45 seconds.
    await expect(guest.getByText("Reconnecting…")).toBeVisible({ timeout: 60_000 });
    await expect(member(host, "Guesty")).toContainText("away", { timeout: 60_000 });

    await guest.context().setOffline(false);
    await expect(guest.getByText("Reconnecting…")).toBeHidden({ timeout: 30_000 });
    await expect(member(guest, "Guesty")).toContainText("online");
    await expect(member(host, "Guesty")).toContainText("online");
    expect(await guest.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);

    for (const p of [host, guest]) await p.context().close();
  });
});
