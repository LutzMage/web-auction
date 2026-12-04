import { type Browser, type Page, expect, test } from "@playwright/test";

// Same helpers as presence.spec.ts; kept local so each spec file reads on its own.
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

test.describe("room master tools", () => {
  test.setTimeout(60_000);

  test("AC-07 and AC-12: the room master hands over the role by keyboard, and both pages update without a reload", async ({
    browser,
    baseURL,
  }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    const code = await createRoom(host);
    await guest.getByLabel("Join with a code").fill(code);
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(member(host, "Guesty")).toContainText("online");
    await expect(member(guest, "Hosty")).toContainText("online");

    // AC-01: only the room master has Manage buttons. The marker proves neither page reloads.
    await expect(host.getByRole("button", { name: "Manage Guesty" })).toBeVisible();
    await expect(guest.getByRole("button", { name: /^Manage/ })).toHaveCount(0);
    for (const p of [host, guest]) await p.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));

    // Menu, then dialog, with the keyboard only. Escape cancels and focus returns to Manage.
    const manage = host.getByRole("button", { name: "Manage Guesty" });
    await manage.focus();
    await host.keyboard.press("Enter");
    await expect(host.getByRole("button", { name: "Make room master" })).toBeVisible();
    // The menu opens in tab order: Mute for 5 minutes first, then Make room master.
    await host.keyboard.press("Tab");
    await expect(host.getByRole("button", { name: "Mute for 5 minutes" })).toBeFocused();
    await host.keyboard.press("Tab");
    await expect(host.getByRole("button", { name: "Make room master" })).toBeFocused();
    await host.keyboard.press("Enter");
    const dialog = host.getByRole("dialog", { name: "Make Guesty room master?" });
    await expect(dialog).toContainText("You'll lose the room master tools.");
    await host.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(manage).toBeFocused();

    // Again, and confirm.
    await manage.click();
    await host.getByRole("button", { name: "Make room master" }).click();
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect(dialog).toBeHidden();

    // The badge moves, the new master gets the notice and the tools, and the old one loses them.
    await expect(member(host, "Guesty")).toContainText("Room master");
    await expect(member(host, "Hosty")).not.toContainText("Room master");
    await expect(member(guest, "Guesty")).toContainText("Room master");
    await expect(guest.getByRole("status").filter({ hasText: "You're now the room master" })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Manage Hosty" })).toBeVisible();
    await expect(host.getByRole("button", { name: /^Manage/ })).toHaveCount(0);
    for (const p of [host, guest]) {
      expect(await p.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
    }

    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-12: at 360px wide the menu and dialog fit and the page doesn't scroll sideways", async ({ browser, baseURL }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    await guest.getByLabel("Join with a code").fill(await createRoom(host));
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(member(host, "Guesty")).toContainText("online");
    await host.setViewportSize({ width: 360, height: 640 });

    await host.getByRole("button", { name: "Manage Guesty" }).click();
    const item = host.getByRole("button", { name: "Make room master" });
    await expect(item).toBeInViewport({ ratio: 1 });
    await item.click();
    const dialog = host.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Confirm" })).toBeInViewport({ ratio: 1 });
    expect(await host.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    for (const p of [host, guest]) await p.context().close();
  });
});
