import { type Browser, type Page, expect, test } from "@playwright/test";

// Same helpers as game.spec.ts; kept local so each spec file reads on its own.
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

async function join(page: Page, code: string) {
  await page.getByLabel("Join with a code").fill(code);
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page).toHaveURL(`/rooms/${code}`);
}

const member = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });
const bidButton = (page: Page) => page.getByRole("button", { name: /^Bid \$\d+$/ });
// True when the page is wider than the window: something would scroll sideways.
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

async function startRoom(browser: Browser, baseURL: string | undefined, names: string[]) {
  const [host, ...others] = await Promise.all(names.map((n) => newPlayer(browser, baseURL, n)));
  await host.getByRole("button", { name: "Create a room" }).click();
  await expect(host).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  const code = (await host.getByTestId("room-code").innerText()).trim();
  for (const p of others) await join(p, code);
  return { host, others, code };
}

test.describe("late arrivals and leaving", () => {
  test.setTimeout(120_000);

  test("AC-10: a player who joins during a game watches, can't bid, and plays the next game", async ({ browser, baseURL }) => {
    const {
      host,
      others: [guest],
      code,
    } = await startRoom(browser, baseURL, ["Hosty", "Guesty"]);
    await host.getByRole("button", { name: "Start game" }).click();
    await expect(host.getByText(/^Turn 1 · /)).toBeVisible();
    // The third player arrives after the game has started, on a phone-sized screen to check the line and the tag fit.
    const third = await newPlayer(browser, baseURL, "Third");
    await third.setViewportSize({ width: 360, height: 740 });
    await join(third, code);

    // Everyone sees the tag. Third sees why there's no bid box, and no money of their own.
    for (const page of [host, guest, third]) await expect(member(page, "Third").getByText("Watching", { exact: true })).toBeVisible();
    await expect(third.getByText("You joined during a game. You'll play the next one")).toBeVisible();
    await expect(bidButton(third)).toHaveCount(0);
    await expect(third.getByLabel("Or offer another amount")).toHaveCount(0);
    await expect(member(host, "Third")).not.toContainText("$");
    expect(await overflows(third)).toBe(false);

    // Guesty leaves: only Hosty can still play, so the game ends at this turn's sale.
    await guest.getByRole("button", { name: "Leave room" }).click();
    await expect(guest).toHaveURL("/");
    for (const page of [host, third]) await expect(page.getByRole("heading", { name: "Game over" })).toBeVisible({ timeout: 25_000 });
    // Third watched the whole game: they're not in the ranking.
    await expect(third.getByRole("list", { name: "Results" }).getByText("Third")).toHaveCount(0);

    // The next game: Hosty and Third both play, with $800 and a bid box.
    await host.getByRole("button", { name: "Start game" }).click();
    for (const page of [host, third]) {
      await expect(page.getByText("Turn 1 · 34 cards left")).toBeVisible();
      for (const name of ["Hosty", "Third"]) {
        await expect(member(page, name)).toContainText("$800");
        await expect(member(page, name).getByText("Watching", { exact: true })).toHaveCount(0);
      }
    }
    await expect(bidButton(third)).toBeVisible();
    expect(await overflows(third)).toBe(false);

    for (const p of [host, guest, third]) await p.context().close();
  });

  test("AC-11: a player who leaves during a game and comes back has the same money, cards and points", async ({ browser, baseURL }) => {
    const {
      host,
      others: [guest, third],
      code,
    } = await startRoom(browser, baseURL, ["Hosty", "Guesty", "Third"]);
    await host.getByRole("button", { name: "Start game" }).click();

    // Guesty buys the first card with the minimum offer.
    await guest.getByRole("button", { name: /^Bid \$\d+$/ }).click();
    await expect(host.getByText(/^Sold: .* to Guesty for \$\d+$/)).toBeVisible({ timeout: 25_000 });
    const row = member(host, "Guesty");
    await expect(row.getByText(/^[1-9]\d* pts$/)).toBeVisible();
    const before = await row.innerText();

    // During the break, Guesty leaves: the seat frees and the row goes. Two players can still play, so the game goes on.
    await guest.getByRole("button", { name: "Leave room" }).click();
    await expect(guest).toHaveURL("/");
    await expect(member(host, "Guesty")).toHaveCount(0);
    await expect(host.getByText(/^Turn 1 · /)).toBeVisible();

    // Back with the code: the same row, with the same money, points and cards.
    await join(guest, code);
    await expect(member(host, "Guesty")).toHaveCount(1);
    await expect.poll(() => member(host, "Guesty").innerText()).toBe(before);
    await expect(member(guest, "Guesty")).toContainText(/\$\d+/);
    await expect(member(guest, "Guesty").getByText(/^[1-9]\d* pts$/)).toBeVisible();
    await expect(member(guest, "Guesty").getByText("Watching", { exact: true })).toHaveCount(0);

    for (const p of [host, guest, third]) await p.context().close();
  });
});
