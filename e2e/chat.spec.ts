import { type Browser, type Page, expect, test } from "@playwright/test";

// Same helpers as presence.spec.ts; kept local so each spec file reads on its own.
async function newPlayer(
  browser: Browser,
  baseURL: string | undefined,
  name: string,
): Promise<Page> {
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

async function joinRoom(page: Page, code: string) {
  await page.getByLabel("Join with a code").fill(code);
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page).toHaveURL(`/rooms/${code}`);
}

const log = (page: Page) => page.getByRole("log", { name: "Chat messages" });
const say = async (page: Page, text: string) => {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("textbox", { name: "Message" }).press("Enter");
};
// The body of each message, in display order.
const bodies = (page: Page) =>
  log(page).locator("li > p:nth-child(2)").allInnerTexts();

async function twoPlayersInARoom(
  browser: Browser,
  baseURL: string | undefined,
) {
  const host = await newPlayer(browser, baseURL, "Hosty");
  const guest = await newPlayer(browser, baseURL, "Guesty");
  await joinRoom(guest, await createRoom(host));
  await expect(
    host.getByRole("listitem").filter({ hasText: "Guesty" }),
  ).toContainText("online");
  await expect(guest.getByRole("textbox", { name: "Message" })).toBeVisible();
  return { host, guest };
}

test.describe("chat", () => {
  test.setTimeout(60_000);

  test("AC-05: players chat with the keyboard and see the same messages in the same order", async ({
    browser,
    baseURL,
  }) => {
    const { host, guest } = await twoPlayersInARoom(browser, baseURL);

    // An empty message can't be sent.
    await host.getByRole("textbox", { name: "Message" }).fill("   ");
    await expect(host.getByRole("button", { name: "Send" })).toBeDisabled();

    await say(host, "one from host");
    await expect(log(guest)).toContainText("one from host");
    await say(guest, "two from guest");
    await expect(log(host)).toContainText("two from guest");
    await say(host, "three <b>not bold</b>");
    await expect(log(guest)).toContainText("three <b>not bold</b>"); // wait, so the server order is the one we expect
    await say(guest, "four from guest");
    await expect(log(host)).toContainText("four from guest");

    const expected = [
      "one from host",
      "two from guest",
      "three <b>not bold</b>",
      "four from guest",
    ];
    await expect.poll(() => bodies(host)).toEqual(expected);
    await expect.poll(() => bodies(guest)).toEqual(expected);
    // Own messages are labeled "You", others show the sender's name.
    await expect(log(host).getByText("You").first()).toBeVisible();
    await expect(log(host).getByText("Guesty").first()).toBeVisible();

    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-05: a message over 500 characters is refused, not cut", async ({
    browser,
    baseURL,
  }) => {
    const { host, guest } = await twoPlayersInARoom(browser, baseURL);
    await say(host, "x".repeat(501));
    await expect(
      host.getByRole("alert").filter({ hasText: "Too long" }),
    ).toBeVisible();
    await expect(host.getByRole("textbox", { name: "Message" })).toHaveValue(
      "x".repeat(501),
    ); // text is kept
    await expect(log(guest)).not.toContainText("xxx");
    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-06: a reload shows the last 50 of 55 messages", async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const { host, guest } = await twoPlayersInARoom(browser, baseURL);
    // Two senders, so the 10-per-10-seconds limit isn't hit; 5 messages each per round.
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < 5; i++) {
        for (const [p, who] of [
          [host, "h"],
          [guest, "g"],
        ] as const) {
          const n = round * 5 + i;
          if (n >= (p === guest ? 27 : 28)) continue; // 28 + 27 = 55 in total
          await say(p, `${who}${n}`);
        }
      }
      await host.waitForTimeout(10_000); // let the rate-limit window pass
    }
    await guest.reload();
    await expect(guest.getByRole("textbox", { name: "Message" })).toBeVisible();
    await expect
      .poll(async () => (await bodies(guest)).length, { timeout: 15_000 })
      .toBe(50);
    const seen = await bodies(guest);
    expect(seen).toEqual(await bodies(host).then((b) => b.slice(-50)));
    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-13: sending too fast shows the reason and Retry", async ({
    browser,
    baseURL,
  }) => {
    const { host, guest } = await twoPlayersInARoom(browser, baseURL);
    for (let i = 0; i < 12; i++) await say(host, `fast ${i}`);
    await expect(
      host.getByText("You're sending too fast").first(),
    ).toBeVisible();
    await expect(
      host.getByRole("button", { name: /^Retry/ }).first(),
    ).toBeVisible();
    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-15: at 360px a 500-letter word wraps and the message box stays reachable", async ({
    browser,
    baseURL,
  }) => {
    const { host, guest } = await twoPlayersInARoom(browser, baseURL);
    await host.setViewportSize({ width: 360, height: 640 });
    await say(guest, "w".repeat(500));
    await expect(log(host)).toContainText("www");
    expect(
      await host.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await host
      .getByRole("textbox", { name: "Message" })
      .scrollIntoViewIfNeeded();
    await expect(
      host.getByRole("textbox", { name: "Message" }),
    ).toBeInViewport();
    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-14: a focused Retry button isn't hidden behind the sticky message box", async ({ browser, baseURL }) => {
    const { host, guest } = await twoPlayersInARoom(browser, baseURL);
    for (const size of [{ width: 1024, height: 768 }, { width: 360, height: 740 }]) {
      await host.setViewportSize(size);
      for (let i = 0; i < 12; i++) await say(host, `fast ${i}`);
      const retry = host.getByRole("button", { name: /^Retry/ }).last();
      await expect(retry).toBeVisible();
      // Wait for every reply, so no new Retry lands below after the focus and `.last()` stays the button we focused.
      await expect(log(host).getByText("Sending…")).toHaveCount(0);
      // Worst case: the page is scrolled so the log ends at the bottom of the screen, under the stuck form.
      await host.evaluate(() => {
        const log = document.querySelector('[role="log"]')!;
        window.scrollBy(0, log.getBoundingClientRect().bottom - window.innerHeight);
      });
      await retry.focus();
      const [button, form] = await Promise.all([retry.boundingBox(), host.getByRole("region", { name: "Chat" }).locator("form").boundingBox()]);
      expect(button!.y + button!.height).toBeLessThanOrEqual(form!.y + 1);
      await host.waitForTimeout(10_000); // let the rate-limit window pass before the next size
    }
    for (const p of [host, guest]) await p.context().close();
  });
});
