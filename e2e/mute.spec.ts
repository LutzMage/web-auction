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
const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

test.describe("mute", () => {
  test.setTimeout(60_000);

  // The 5 minutes running out (AC-03) is checked by hand: this test doesn't wait for it.
  test("AC-02, AC-03 (unmute) and AC-11: the room master mutes a player, and unmuting or a hand-over brings the box back", async ({
    browser,
    baseURL,
  }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    await guest.getByLabel("Join with a code").fill(await createRoom(host));
    await guest.getByRole("button", { name: "Join", exact: true }).click();
    await expect(member(host, "Guesty")).toContainText("online");
    await expect(box(guest)).toBeVisible();

    // Mute acts at once, with no dialog. The guest isn't offered the tools.
    await expect(guest.getByRole("button", { name: /^Manage/ })).toHaveCount(0);
    await host.getByRole("button", { name: "Manage Guesty" }).click();
    await host.getByRole("button", { name: "Mute for 5 minutes" }).click();

    // Both pages show the tag, as text. The muted player's box is replaced by the notice.
    await expect(member(host, "Guesty")).toContainText(/Muted until \d\d:\d\d/);
    await expect(member(guest, "Guesty")).toContainText(/Muted until \d\d:\d\d/);
    await expect(guest.getByRole("status").filter({ hasText: /You're muted until \d\d:\d\d/ })).toBeVisible();
    await expect(box(guest)).toHaveCount(0);

    // The room master's own box is untouched, and the menu now offers Unmute.
    await expect(box(host)).toBeVisible();
    await host.getByRole("button", { name: "Manage Guesty" }).click();
    await host.getByRole("button", { name: "Unmute" }).click();
    await expect(member(host, "Guesty")).not.toContainText("Muted until");
    await expect(member(guest, "Guesty")).not.toContainText("Muted until");
    await expect(box(guest)).toBeVisible();

    // AC-11: a muted player who becomes room master is unmuted at that moment.
    await host.getByRole("button", { name: "Manage Guesty" }).click();
    await host.getByRole("button", { name: "Mute for 5 minutes" }).click();
    await expect(box(guest)).toHaveCount(0);
    await host.getByRole("button", { name: "Manage Guesty" }).click();
    await host.getByRole("button", { name: "Make room master" }).click();
    await host.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
    await expect(box(guest)).toBeVisible();
    await expect(member(host, "Guesty")).not.toContainText("Muted until");

    for (const p of [host, guest]) await p.context().close();
  });
});
