import { type Browser, type Page, expect, test } from "@playwright/test";

// Same helpers as auction.spec.ts; kept local so each spec file reads on its own.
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

const member = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });
// The points span alone: spans in a row have no text between them, so "$800" and "0 pts" read as "$8000 pts" together.
const points = (page: Page, name: string) => member(page, name).getByText(/^\d+ pts$/);

// A whole game: every turn real, so it waits out four 10-second auctions (about 50 seconds).
test("AC-04, AC-05, AC-07 and AC-13: a game played to the end shows its results, and a second game starts fresh", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const host = await newPlayer(browser, baseURL, "Hosty");
  const guest = await newPlayer(browser, baseURL, "Guesty");
  await host.getByRole("button", { name: "Create a room" }).click();
  await expect(host).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  const code = (await host.getByTestId("room-code").innerText()).trim();
  await guest.getByLabel("Join with a code").fill(code);
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await expect(guest).toHaveURL(`/rooms/${code}`);
  await host.getByRole("button", { name: "Start game" }).click();

  // Guesty takes the minimum offer every turn, and nobody raises: four cards, four wins, whoever is marked.
  for (let turn = 1; turn <= 4; turn++) {
    await expect(guest.getByText(new RegExp(`^Turn ${turn} · \\d+ cards left$`))).toBeVisible();
    await guest.getByRole("button", { name: /^Bid \$\d+$/ }).click();
    // After the 4th card there's no break: the sale ends the game, and the results replace the sale line.
    if (turn < 4) {
      await expect(guest.getByText(/^Sold: .* to Guesty for \$\d+$/)).toBeVisible({ timeout: 25_000 });
      await host.getByRole("button", { name: "Next card" }).click();
      await expect(guest.getByText(new RegExp(`^Turn ${turn + 1} · `))).toBeVisible();
    }
  }

  // The results, the same on both pages: Guesty wins, and Hosty holds no cards.
  for (const page of [host, guest]) {
    await expect(page.getByRole("heading", { name: "Game over" })).toBeVisible({ timeout: 25_000 });
    const rows = page.getByRole("list", { name: "Results" }).getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("1.");
    await expect(rows.nth(0)).toContainText("Guesty");
    await expect(rows.nth(0)).toContainText("Winner");
    await expect(rows.nth(0).getByText(/^[1-9]\d* pts$/)).toBeVisible();
    await expect(rows.nth(1)).toContainText("Hosty");
    await expect(rows.nth(1)).toContainText("0 pts");
    await expect(rows.nth(1)).toContainText("No cards");
    await expect(rows.nth(1)).toContainText("$800 left");
    await expect(rows.nth(1)).not.toContainText("Winner");
    // With no game running, the member rows show no money, points or tags: the results show the last game.
    await expect(page.getByRole("list", { name: "Players" }).getByText(/^\d+ pts$/)).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Players" }).getByText("Done", { exact: true })).toHaveCount(0);
  }
  await expect(host.getByRole("button", { name: "Start game" })).toBeEnabled();
  await expect(guest.getByRole("button", { name: "Start game" })).toHaveCount(0);

  // At phone width the results are a list that wraps: nothing scrolls sideways.
  await guest.setViewportSize({ width: 360, height: 740 });
  await expect(guest.getByRole("heading", { name: "Game over" })).toBeVisible();
  expect(await guest.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);

  // A reload shows the same results.
  await guest.reload();
  await expect(guest.getByRole("heading", { name: "Game over" })).toBeVisible();
  await expect(guest.getByRole("list", { name: "Results" }).getByRole("listitem")).toHaveCount(2);

  // A second game starts fresh: $800, no points, no cards, and the results are gone.
  await host.getByRole("button", { name: "Start game" }).click();
  for (const page of [host, guest]) {
    await expect(page.getByText("Turn 1 · 34 cards left")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Game over" })).toHaveCount(0);
    for (const name of ["Hosty", "Guesty"]) {
      await expect(member(page, name)).toContainText("$800");
      await expect(points(page, name)).toHaveText("0 pts");
      await expect(member(page, name).getByText("No cards")).toBeVisible();
    }
  }

  for (const p of [host, guest]) await p.context().close();
});
