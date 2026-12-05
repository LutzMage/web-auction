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

// Two players in a room with an auction just started. Returns who is marked and the starting price.
async function startAuction(browser: Browser, baseURL: string | undefined) {
  const host = await newPlayer(browser, baseURL, "Hosty");
  const guest = await newPlayer(browser, baseURL, "Guesty");
  await host.getByRole("button", { name: "Create a room" }).click();
  await expect(host).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  const code = (await host.getByTestId("room-code").innerText()).trim();
  await guest.getByLabel("Join with a code").fill(code);
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await expect(guest).toHaveURL(`/rooms/${code}`);
  await expect(host.getByRole("button", { name: "Start game" })).toBeEnabled();
  await host.getByRole("button", { name: "Start game" }).click();
  const line = await host.getByText(/is marked: if nobody offers/).innerText();
  const [, marked, price] = line.match(/^(\w+) is marked: if nobody offers, \w+ buys at \$(\d+)$/)!;
  return { host, guest, marked, price: Number(price) };
}

test.describe("offers", () => {
  test.setTimeout(90_000);

  test("AC-05 and AC-15: a first offer below the starting price is refused; a player who isn't marked buys at the starting price", async ({
    browser,
    baseURL,
  }) => {
    const { host, guest, marked, price } = await startAuction(browser, baseURL);
    const byName = { Hosty: host, Guesty: guest } as const;
    const buyer = marked === "Hosty" ? "Guesty" : "Hosty";
    const [bidder, other] = [byName[buyer as keyof typeof byName], byName[marked as keyof typeof byName]];

    // One dollar below the starting price: refused with its reason, and nothing changes for anyone.
    await bidder.getByLabel("Or offer another amount").fill(String(price - 1));
    await bidder.getByRole("button", { name: "Bid", exact: true }).click();
    await expect(bidder.getByText(`Too low: the first offer must be at least $${price}`)).toBeVisible();
    await expect(other.getByText("No offers yet")).toBeVisible();

    // The starting price itself: it shows at once, and the other page follows.
    await bidder.getByRole("button", { name: `Bid $${price}` }).click();
    await expect(bidder.getByText("You have the highest offer")).toBeVisible();
    await expect(other.getByText(`by ${buyer}`)).toBeVisible();
    // The marked player may raise, the one who isn't marked can't while holding the highest offer.
    await expect(other.getByRole("button", { name: `Bid $${price + 1}` })).toBeVisible();
    await expect(bidder.getByRole("button", { name: /^Bid / })).toHaveCount(0);

    // Nobody raises: the highest bidder buys, and the marked player pays nothing.
    for (const page of [host, guest]) {
      await expect(page.getByText(new RegExp(`^Sold: .* to ${buyer} for \\$${price}$`))).toBeVisible({ timeout: 25_000 });
      await expect(member(page, buyer)).toContainText(`$${800 - price}`);
      await expect(points(page, buyer)).toHaveText(/^[1-9]\d* pts$/);
      await expect(member(page, marked)).toContainText("$800");
      await expect(points(page, marked)).toHaveText("0 pts");
      await expect(member(page, marked).getByText("No cards")).toBeVisible();
    }

    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-03 and AC-04: a bidding war, with one offer sent as /bid that never reaches the chat; the highest wins", async ({
    browser,
    baseURL,
  }) => {
    const { host, guest, price } = await startAuction(browser, baseURL);

    // Guesty opens with the smallest bid button.
    await guest.getByRole("button", { name: `Bid $${price}` }).click();
    await expect(host.getByText("by Guesty")).toBeVisible();

    // Hosty outbids from the chat box. The offer isn't a message: nobody sees it in the chat.
    await host.getByRole("textbox", { name: "Message" }).fill(`/bid ${price + 10}`);
    await host.getByRole("button", { name: "Send" }).click();
    await expect(guest.getByText(`$${price + 10}`, { exact: true })).toBeVisible();
    await expect(host.getByText("You have the highest offer")).toBeVisible();

    // A bad /bid only explains itself.
    await host.getByRole("textbox", { name: "Message" }).fill("/bid hello");
    await host.getByRole("button", { name: "Send" }).click();
    await expect(host.getByText("Write /bid and an amount, like /bid 150")).toBeVisible();

    // Guesty raises from the amount field, with Enter.
    await guest.getByLabel("Or offer another amount").fill(String(price + 20));
    await guest.keyboard.press("Enter");
    await expect(host.getByText(`by Guesty`)).toBeVisible();
    await expect(host.getByText(`$${price + 20}`, { exact: true })).toBeVisible();

    // The highest offer wins; money moves on every page, and the chat never saw a /bid line.
    for (const page of [host, guest]) {
      await expect(page.getByText(new RegExp(`^Sold: .* to Guesty for \\$${price + 20}$`))).toBeVisible({ timeout: 25_000 });
      await expect(member(page, "Guesty")).toContainText(`$${800 - price - 20}`);
      await expect(points(page, "Guesty")).toHaveText(/^[1-9]\d* pts$/);
      await expect(member(page, "Hosty")).toContainText("$800");
      await expect(points(page, "Hosty")).toHaveText("0 pts");
      await expect(member(page, "Hosty").getByText("No cards")).toBeVisible();
      await expect(page.getByRole("log", { name: "Chat messages" }).getByText("/bid")).toHaveCount(0);
    }

    for (const p of [host, guest]) await p.context().close();
  });
});
