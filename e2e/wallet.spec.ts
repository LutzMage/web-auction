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

async function join(page: Page, code: string) {
  await page.getByLabel("Join with a code").fill(code);
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page).toHaveURL(`/rooms/${code}`);
}

const member = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });

test("rows show no money before a game and $800 and no cards once it starts, even after a rejoin", async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const host = await newPlayer(browser, baseURL, "Hosty");
  const guest = await newPlayer(browser, baseURL, "Guesty");
  await host.getByRole("button", { name: "Create a room" }).click();
  await expect(host).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  const code = (await host.getByTestId("room-code").innerText()).trim();
  await join(guest, code);

  // No game yet: both rows are there, and neither shows money or items.
  for (const page of [host, guest]) {
    for (const name of ["Hosty", "Guesty"]) {
      await expect(member(page, name)).toContainText("online");
      await expect(member(page, name)).not.toContainText("$");
      await expect(member(page, name)).not.toContainText("pts");
    }
  }

  // Leaving frees the seat; coming back with the code gives the row again, still without money.
  await guest.getByRole("button", { name: "Leave room" }).click();
  await expect(guest).toHaveURL("/");
  await expect(member(host, "Guesty")).toHaveCount(0);
  await join(guest, code);
  await expect(member(host, "Guesty")).toContainText("online");
  await expect(member(host, "Guesty")).not.toContainText("$");

  // Start game: every seated player gets $800 and no cards, on both pages.
  await host.getByRole("button", { name: "Start game" }).click();
  for (const page of [host, guest]) {
    for (const name of ["Hosty", "Guesty"]) {
      await expect(member(page, name)).toContainText("$800");
      await expect(member(page, name).getByText(/^0 pts$/)).toBeVisible();
      await expect(member(page, name).getByText("No cards")).toBeVisible();
    }
  }

  for (const p of [host, guest]) await p.context().close();
});
