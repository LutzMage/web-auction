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

test("AC-01, AC-02 and AC-06: the room master starts an auction, and the marked player buys it when the countdown ends", async ({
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
  const start = host.getByRole("button", { name: "Start auction" });
  await expect(start).toBeDisabled();
  await expect(host.getByText("Needs 2 players")).toBeVisible();
  // Only the room master gets the button.
  await guest.getByLabel("Join with a code").fill(code);
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await expect(guest).toHaveURL(`/rooms/${code}`);
  await expect(guest.getByRole("button", { name: "Start auction" })).toHaveCount(0);

  // By keyboard: focus the button and press Enter.
  await expect(start).toBeEnabled();
  await start.focus();
  await host.keyboard.press("Enter");

  // Every page shows the item, who is marked, "No offers yet" and the countdown.
  for (const page of [host, guest]) {
    await expect(page.getByText(/is marked: if nobody offers, \w+ buys at \$\d+/)).toBeVisible();
    await expect(page.getByText("No offers yet")).toBeVisible();
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(page.getByRole("button", { name: "Start auction" })).toHaveCount(0);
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
  // The master can start another one.
  await expect(host.getByRole("button", { name: "Start auction" })).toBeEnabled();

  // Money moves once, and the item count goes up by one, on every page.
  for (const page of [host, guest]) {
    await expect(member(page, marked)).toContainText(`$${500 - Number(price)}`);
    await expect(member(page, marked)).toContainText("1 item");
    await expect(member(page, other)).toContainText("$500");
    await expect(member(page, other)).toContainText("0 items");
  }

  for (const p of [host, guest]) await p.context().close();
});
