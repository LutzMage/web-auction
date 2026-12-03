import { type Browser, type Page, expect, test } from "@playwright/test";

const CODE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

// Each player is a fresh guest in its own browser context, like a private window.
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

// Types the code the way a person would: lowercase, with a space in the middle.
async function joinWithCode(page: Page, code: string) {
  await page.getByLabel("Join with a code").fill(`${code.slice(0, 3)} ${code.slice(3)}`.toLowerCase());
  await page.getByRole("button", { name: "Join", exact: true }).click();
}

test.describe("rooms", () => {
  test.setTimeout(90_000);

  test("AC-01 and AC-10: creating a room seats the creator as room master", async ({ browser, baseURL }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const code = await createRoom(host);
    expect(code).toMatch(CODE);

    const members = host.getByRole("listitem");
    await expect(members).toHaveCount(1);
    await expect(members.first()).toContainText("Hosty");
    await expect(members.first()).toContainText("Room master");

    // With a seat, home offers the way back instead of create and join.
    await host.goto("/");
    await expect(host.getByRole("heading", { name: `You're in room ${code}` })).toBeVisible();
    await expect(host.getByRole("button", { name: "Create a room" })).toHaveCount(0);
    await host.getByRole("link", { name: "Go back" }).click();
    await expect(host).toHaveURL(`/rooms/${code}`);
    await host.context().close();
  });

  test("a second player joins with a messy code", async ({ browser, baseURL }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    const code = await createRoom(host);

    await joinWithCode(guest, code);
    await expect(guest).toHaveURL(`/rooms/${code}`);
    await expect(guest.getByRole("listitem")).toHaveCount(2);
    await expect(guest.getByRole("listitem").nth(0)).toContainText("Hosty");
    await expect(guest.getByRole("listitem").nth(1)).toContainText("Guesty");
    await host.context().close();
    await guest.context().close();
  });

  test("AC-03: an unknown code shows an error and stays on home", async ({ browser, baseURL }) => {
    const player = await newPlayer(browser, baseURL, "Lostie");
    // The code field also cleans typing: spaces and dashes drop, letters go uppercase.
    await player.getByLabel("Join with a code").fill("22-22 22");
    await expect(player.getByLabel("Join with a code")).toHaveValue("222222");
    await player.getByRole("button", { name: "Join", exact: true }).click();
    await expect(player.getByText("No open room with that code")).toBeVisible();
    await expect(player).toHaveURL("/");
    await player.context().close();
  });

  test("AC-04: a seventh player sees that the room is full", async ({ browser, baseURL }) => {
    const host = await newPlayer(browser, baseURL, "Host");
    const code = await createRoom(host);
    const others: Page[] = [];
    for (let i = 1; i <= 6; i++) {
      const p = await newPlayer(browser, baseURL, `Player${i}`);
      others.push(p);
      await joinWithCode(p, code);
      if (i < 6) await expect(p).toHaveURL(`/rooms/${code}`);
    }
    // Host plus five fill the room, so the sixth joiner is the seventh player.
    const seventh = others[5];
    await expect(seventh.getByText("This room is full")).toBeVisible();
    await expect(seventh).toHaveURL("/");
    for (const p of [host, ...others]) await p.context().close();
  });

  test("AC-11: a link opens the room with a Join this room button", async ({ browser, baseURL }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const guest = await newPlayer(browser, baseURL, "Guesty");
    const code = await createRoom(host);

    await guest.goto(`/rooms/${code}`);
    await guest.getByRole("button", { name: "Join this room" }).click();
    await expect(guest.getByRole("listitem")).toHaveCount(2);
    await expect(guest.getByRole("button", { name: "Leave room" })).toBeVisible();
    await host.context().close();
    await guest.context().close();
  });

  test("a closed or unknown room says so, and signed-out visitors are asked to sign in", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const visitor = await context.newPage();
    await visitor.goto("/rooms/222222");
    await expect(visitor.getByRole("heading", { name: "Sign in to join this room" })).toBeVisible();
    await visitor.getByRole("button", { name: "Sign in as a guest" }).click();
    await visitor.getByLabel("Nickname").fill("Visitor");
    await visitor.getByRole("button", { name: "Sign in with Guest" }).click();
    // Signing in brings the visitor back to the room they came for.
    await expect(visitor).toHaveURL("/rooms/222222");
    await expect(visitor.getByRole("heading", { name: "This room doesn't exist or has closed" })).toBeVisible();
    await visitor.getByRole("link", { name: "Go home" }).click();
    await expect(visitor).toHaveURL("/");
    await context.close();
  });

  test("leaving returns home, and the code still works for others", async ({ browser, baseURL }) => {
    const host = await newPlayer(browser, baseURL, "Hosty");
    const second = await newPlayer(browser, baseURL, "Second");
    const third = await newPlayer(browser, baseURL, "Third");
    const code = await createRoom(host);
    await joinWithCode(second, code);
    await expect(second).toHaveURL(`/rooms/${code}`);

    await host.getByRole("button", { name: "Leave room" }).click();
    await expect(host).toHaveURL("/");
    await expect(host.getByRole("button", { name: "Create a room" })).toBeVisible();

    await joinWithCode(third, code);
    await expect(third).toHaveURL(`/rooms/${code}`);
    await expect(third.getByRole("listitem")).toHaveCount(2);
    for (const p of [host, second, third]) await p.context().close();
  });
});

test("AC-14 and AC-15: the flow works by keyboard and nothing scrolls sideways at 360px", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 360, height: 740 } });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in as a guest" }).click();
  await page.getByLabel("Nickname").fill("Keyboardy");
  await page.getByRole("button", { name: "Sign in with Guest" }).click();
  await expect(page.getByText("Signed in as Keyboardy")).toBeVisible();

  const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await noSideScroll()).toBe(true);

  // Tab order: Create a room, then the code field. Enter on the focused button creates the room.
  await page.getByRole("button", { name: "Create a room" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  expect(await noSideScroll()).toBe(true);

  await page.getByRole("button", { name: "Copy code" }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Leave room" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/");
  await context.close();
});
