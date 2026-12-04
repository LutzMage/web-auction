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

// The Players list only: the Banned list has items too, and would match a name filter.
const player = (page: Page, name: string) =>
  page.getByRole("list", { name: "Players", exact: true }).getByRole("listitem").filter({ hasText: name });
const banned = (page: Page) => page.getByRole("list", { name: "Banned players" });

test.describe("ban", () => {
  test.setTimeout(90_000);

  test("AC-05, AC-06 and AC-12: the room master bans a player, who can't rejoin by code or link, then unbans them", async ({
    browser,
    baseURL,
  }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    const code = await createRoom(host);
    await guest.getByLabel("Join with a code").fill(code);
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(player(host, "Guesty")).toContainText("online");
    // AC-01: nobody is banned yet, so there's no Banned section.
    await expect(banned(host)).toHaveCount(0);

    // The dialog names the player and says what happens. Escape cancels and focus returns to Manage.
    const manage = host.getByRole("button", { name: "Manage Guesty" });
    await manage.click();
    await host.getByRole("button", { name: "Ban" }).click();
    const dialog = host.getByRole("dialog", { name: "Ban Guesty?" });
    await expect(dialog).toContainText("Guesty loses their seat and can't join again until you unban them.");
    await host.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(manage).toBeFocused();
    await expect(player(host, "Guesty")).toBeVisible();

    // Ban, with the keyboard: the menu opens in tab order (Mute, Make room master, Ban).
    await manage.focus();
    await host.keyboard.press("Enter");
    for (let i = 0; i < 3; i++) await host.keyboard.press("Tab");
    await expect(host.getByRole("button", { name: "Ban" })).toBeFocused();
    await host.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Ban" }).click();
    await expect(dialog).toBeHidden();

    // The room master's list loses the player and gains the Banned section. The player's page says so.
    await expect(player(host, "Guesty")).toHaveCount(0);
    await expect(banned(host).getByRole("listitem").filter({ hasText: "Guesty" })).toBeVisible();
    await expect(guest.getByRole("heading", { name: "You were banned from this room" })).toBeVisible();
    await expect(guest.getByRole("link", { name: "Go home" })).toBeVisible();

    // The room's link shows the same instead of Join this room. By code, the form says why.
    await guest.goto(`/rooms/${code}`);
    await expect(guest.getByRole("heading", { name: "You were banned from this room" })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Join this room" })).toHaveCount(0);
    await guest.goto("/");
    await guest.getByLabel("Join with a code").fill(code);
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(guest.getByText("You can't join this room")).toBeVisible();

    // Unban by keyboard. The row goes, and focus doesn't fall to <body>.
    await host.getByRole("button", { name: "Unban Guesty" }).focus();
    await host.keyboard.press("Enter");
    await expect(banned(host)).toHaveCount(0);
    await expect(host.getByRole("heading", { name: /^Players/ })).toBeFocused();

    // Unbanning doesn't give the seat back: the player joins again with the code.
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(guest).toHaveURL(`/rooms/${code}`);
    await expect(player(host, "Guesty")).toContainText("online");

    for (const p of [host, guest]) await p.context().close();
  });
});
