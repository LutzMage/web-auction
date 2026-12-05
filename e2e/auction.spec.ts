import { type Browser, type Page, expect, test } from "@playwright/test";

// Same helpers as wallet.spec.ts; kept local so each spec file reads on its own.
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

test("AC-01, AC-02, AC-03 and AC-06: the room master starts a game, the marked player buys the first card, and Next card starts turn 2", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const host = await newPlayer(browser, baseURL, "Hosty");
  const guest = await newPlayer(browser, baseURL, "Guesty");
  await host.getByRole("button", { name: "Create a room" }).click();
  await expect(host).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  const code = (await host.getByTestId("room-code").innerText()).trim();

  // With one player seated the button is disabled and says why.
  const start = host.getByRole("button", { name: "Start game" });
  await expect(start).toBeDisabled();
  await expect(host.getByText("Needs 2 players")).toBeVisible();
  // Only the room master gets the button.
  await guest.getByLabel("Join with a code").fill(code);
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await expect(guest).toHaveURL(`/rooms/${code}`);
  await expect(guest.getByRole("button", { name: "Start game" })).toHaveCount(0);

  // By keyboard: focus the button and press Enter.
  await expect(start).toBeEnabled();
  await start.focus();
  await host.keyboard.press("Enter");

  // Every page shows turn 1 with all 34 cards, who is marked, "No offers yet" and the countdown.
  for (const page of [host, guest]) {
    await expect(page.getByText("Turn 1 · 34 cards left")).toBeVisible();
    await expect(page.getByText(/is marked: if nobody offers, \w+ buys at \$\d+/)).toBeVisible();
    await expect(page.getByText("No offers yet")).toBeVisible();
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(page.getByRole("button", { name: "Start game" })).toHaveCount(0);
  }
  const line = await host.getByText(/is marked: if nobody offers/).innerText();
  const [, marked, price] = line.match(/^(\w+) is marked: if nobody offers, \w+ buys at \$(\d+)$/)!;
  const other = marked === "Hosty" ? "Guesty" : "Hosty";

  // The countdown is 10 seconds; the sale then shows on every page.
  for (const page of [host, guest]) {
    await expect(page.getByText(`Sold: `).first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText(new RegExp(`^Sold: .* to ${marked} for \\$${price}$`))).toBeVisible();
    await expect(page.getByRole("timer")).toHaveCount(0);
  }
  // The break: everyone sees the countdown, and only the room master gets Next card.
  for (const page of [host, guest]) await expect(page.getByText(/^Next card in \d+ s$/)).toBeVisible();
  await expect(guest.getByRole("button", { name: "Next card" })).toHaveCount(0);

  // Money moves once, and the item count goes up by one, on every page.
  for (const page of [host, guest]) {
    await expect(member(page, marked)).toContainText(`$${800 - Number(price)}`);
    await expect(points(page, marked)).toHaveText(/^[1-9]\d* pts$/);
    await expect(member(page, other)).toContainText("$800");
    await expect(points(page, other)).toHaveText("0 pts");
    await expect(member(page, other).getByText("No cards")).toBeVisible();
  }

  // Next card ends the break at once, by keyboard: turn 2 starts on every page with one card fewer.
  const next = host.getByRole("button", { name: "Next card" });
  await next.focus();
  await host.keyboard.press("Enter");
  for (const page of [host, guest]) {
    await expect(page.getByText("Turn 2 · 33 cards left")).toBeVisible();
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next card" })).toHaveCount(0);
  }

  for (const p of [host, guest]) await p.context().close();
});
