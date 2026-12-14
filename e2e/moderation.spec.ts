import { type Browser, type Locator, type Page, expect, test } from "@playwright/test";

// Acceptance criteria of spec 002 that mute.spec.ts, ban.spec.ts and room-master.spec.ts don't reach.
// Tests that wait in real time carry @slow in the title: skip them with --grep-invert @slow.

// Same helpers as presence.spec.ts; kept local so each spec file reads on its own.
async function newPlayer(
  browser: Browser,
  baseURL: string | undefined,
  name: string,
  opts: { fakeClock?: boolean } = {},
): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  // Installed before the first load so every timer the page makes (and its Date) is the fake one.
  if (opts.fakeClock) await page.clock.install();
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

// Hosty makes the room; the others join in the order given, each seen online by Hosty before the next.
async function room(browser: Browser, baseURL: string | undefined, others: { name: string; fakeClock?: boolean }[]) {
  const hosty = await newPlayer(browser, baseURL, "Hosty");
  const code = await createRoom(hosty);
  const pages: Record<string, Page> = { Hosty: hosty };
  for (const o of others) {
    pages[o.name] = await newPlayer(browser, baseURL, o.name, o);
    await joinRoom(pages[o.name], code);
    await expect(player(hosty, o.name)).toContainText("online");
  }
  return { code, pages };
}

// The Players list only (the Banned list has items too). Matched by the name element, not by text: hasText is a
// case-insensitive substring, so "Ana" would also match the "Manage Bruno" button in Bruno's row.
const player = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Players", exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByText(new RegExp("^" + name + "( \\(you\\))?$")) });
const banned = (page: Page) => page.getByRole("list", { name: "Banned players" });
const box = (page: Page) => page.getByRole("textbox", { name: "Message" });
const log = (page: Page) => page.getByRole("log", { name: "Chat messages" });
const tag = /Muted until \d\d:\d\d/;
const closeAll = (pages: Record<string, Page>) => Promise.all(Object.values(pages).map((p) => p.context().close()));

async function mute(host: Page, name: string) {
  await host.getByRole("button", { name: `Manage ${name}` }).click();
  await host.getByRole("button", { name: "Mute for 5 minutes" }).click();
}

// The whole locator sits inside the viewport, on both axes.
async function fitsViewport(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport({ ratio: 1 });
  const b = (await target.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}
const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.describe("room master tools: remaining acceptance criteria", () => {
  test.setTimeout(60_000);

  test("AC-02: a message sent while the server still has the player muted reaches nobody", async ({ browser, baseURL }) => {
    const { pages } = await room(browser, baseURL, [{ name: "Ana", fakeClock: true }]);
    const { Hosty: hosty, Ana: ana } = pages;
    await mute(hosty, "Ana");
    await expect(ana.getByRole("status").filter({ hasText: /You're muted until/ })).toBeVisible();
    await expect(box(ana)).toHaveCount(0);

    // Ana's page is six minutes ahead, so it believes the mute is over and brings the box back.
    // The server's clock hasn't moved: it still has her muted, and it is the one that decides.
    await ana.clock.fastForward("06:00");
    await expect(ana.getByText("Reconnecting…")).toBeHidden({ timeout: 30_000 }); // the jump may drop her socket once
    await expect(box(ana)).toBeVisible();
    await expect(player(ana, "Ana")).not.toContainText("Muted until");

    await box(ana).fill("sneaky");
    await box(ana).press("Enter");
    await expect(ana.getByText("Not sent. You're muted.")).toBeVisible();
    // Hosty's tag is still up, and the message never reached the room.
    await expect(player(hosty, "Ana")).toContainText(tag);
    await expect(log(hosty)).not.toContainText("sneaky");

    await closeAll(pages);
  });

  test("AC-04: a mute survives leaving and rejoining with the code", async ({ browser, baseURL }) => {
    const { code, pages } = await room(browser, baseURL, [{ name: "Ana" }]);
    const { Hosty: hosty, Ana: ana } = pages;
    await mute(hosty, "Ana");
    await expect(player(hosty, "Ana")).toContainText(tag);
    const until = (await player(hosty, "Ana").innerText()).match(tag)![0];

    await ana.getByRole("button", { name: "Leave room" }).click();
    await expect(ana).toHaveURL("/");
    await expect(player(hosty, "Ana")).toHaveCount(0);
    await joinRoom(ana, code);

    // The same end time, not a fresh 5 minutes, and the box is still replaced.
    await expect(player(ana, "Ana")).toContainText(until);
    await expect(player(hosty, "Ana")).toContainText(until);
    await expect(box(ana)).toHaveCount(0);
    await expect(ana.getByRole("status").filter({ hasText: /You're muted until/ })).toBeVisible();

    await closeAll(pages);
  });

  test("AC-08: when the room master leaves, the longest-seated player takes over at once", async ({ browser, baseURL }) => {
    const { pages } = await room(browser, baseURL, [{ name: "Ana" }, { name: "Bruno" }]);
    const { Hosty: hosty, Ana: ana, Bruno: bruno } = pages;
    await hosty.getByRole("button", { name: "Leave room" }).click();
    await expect(hosty).toHaveURL("/");

    // Ana joined before Bruno, so she is next. No reload on either page.
    for (const p of [ana, bruno]) {
      await expect(player(p, "Ana")).toContainText("Room master");
      await expect(player(p, "Bruno")).not.toContainText("Room master");
      await expect(player(p, "Hosty")).toHaveCount(0);
    }
    await expect(ana.getByRole("status").filter({ hasText: "You're now the room master" })).toBeVisible();
    await expect(ana.getByRole("button", { name: "Manage Bruno" })).toBeVisible();
    await expect(bruno.getByRole("button", { name: /^Manage/ })).toHaveCount(0);

    await closeAll(pages);
  });

  test("AC-09 @slow: the room master closes the tab, and the role moves only after the 2-minute grace", async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(5 * 60_000);
    const { code, pages } = await room(browser, baseURL, [{ name: "Ana" }]);
    const { Hosty: hosty, Ana: ana } = pages;

    // First half: back within 2 minutes, still room master.
    await hosty.close();
    await expect(player(ana, "Hosty")).toContainText("away", { timeout: 15_000 });
    await expect(player(ana, "Hosty")).toContainText("Room master");
    const back = await hosty.context().newPage();
    await back.goto(`/rooms/${code}`);
    await expect(player(ana, "Hosty")).toContainText("online");
    await expect(player(ana, "Hosty")).toContainText("Room master");
    await expect(player(ana, "Ana")).not.toContainText("Room master");
    await expect(player(back, "Hosty")).toContainText("Room master");

    // Second half: gone for good. Ana becomes room master 2 minutes later, plus up to 5 s for the sweep.
    await back.close();
    await expect(player(ana, "Hosty")).toContainText("away", { timeout: 15_000 });
    await expect(player(ana, "Hosty")).toContainText("Room master"); // not yet: the grace is still running
    await expect(player(ana, "Ana")).toContainText("Room master", { timeout: 2 * 60_000 + 30_000 });
    await expect(player(ana, "Hosty")).toHaveCount(0);
    await expect(ana.getByRole("status").filter({ hasText: "You're now the room master" })).toBeVisible();

    await closeAll(pages);
  });

  test("AC-03 @slow: a mute ends by itself after 5 minutes, without a reload", async ({ browser, baseURL }) => {
    test.setTimeout(7 * 60_000);
    const { pages } = await room(browser, baseURL, [{ name: "Ana" }]);
    const { Hosty: hosty, Ana: ana } = pages;
    await mute(hosty, "Ana");
    await expect(player(hosty, "Ana")).toContainText(tag);
    await expect(player(ana, "Ana")).toContainText(tag);
    await expect(box(ana)).toHaveCount(0);
    for (const p of [hosty, ana]) await p.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));

    // Real time: the server decides when the mute ends, so no fake clock here.
    await expect(player(ana, "Ana")).not.toContainText("Muted until", { timeout: 5 * 60_000 + 30_000 });
    await expect(player(hosty, "Ana")).not.toContainText("Muted until");
    await expect(box(ana)).toBeVisible();
    await box(ana).fill("back again");
    await box(ana).press("Enter");
    await expect(log(hosty)).toContainText("back again");
    for (const p of [hosty, ana]) {
      expect(await p.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
    }

    await closeAll(pages);
  });

  test("AC-10: a ban sent by hand from a player who isn't room master is refused", async ({ browser, baseURL }) => {
    const { code, pages } = await room(browser, baseURL, [{ name: "Ana" }, { name: "Bruno" }]);
    const { Hosty: hosty, Ana: ana, Bruno: bruno } = pages;

    // The snippet from the spec, as a string so Playwright's transpiler leaves the dynamic import alone.
    const reply = await ana.evaluate(`(async () => {
      const { io } = await import("/socket.io/socket.io.esm.min.js");
      const s = io();
      return await new Promise((resolve) => {
        s.emit("room:enter", { code: "${code}", callId: crypto.randomUUID(), fresh: false },({ snapshot }) => {
          const bruno = snapshot.members.find((m) => m.name === "Bruno");
          s.emit("room:ban", { userId: bruno.userId }, (r) => { s.disconnect(); resolve(r); });
        });
      });
    })()`);
    expect(reply).toEqual({ ok: false, error: "not_master" });

    // Nothing changed for anyone: Bruno is still seated, and nobody has a Banned section.
    for (const p of [hosty, ana, bruno]) {
      await expect(player(p, "Bruno")).toBeVisible();
      await expect(banned(p)).toHaveCount(0);
    }
    await expect(box(bruno)).toBeVisible();

    await closeAll(pages);
  });

  test("AC-12: at 360px the ban dialog and the Banned section fit and nothing scrolls sideways", async ({ browser, baseURL }) => {
    const { pages } = await room(browser, baseURL, [{ name: "Ana" }]);
    const { Hosty: hosty } = pages;
    await hosty.setViewportSize({ width: 360, height: 640 });

    await hosty.getByRole("button", { name: "Manage Ana" }).click();
    await fitsViewport(hosty, hosty.getByRole("button", { name: "Ban" }));
    await hosty.getByRole("button", { name: "Ban" }).click();
    const dialog = hosty.getByRole("dialog", { name: "Ban Ana?" });
    await fitsViewport(hosty, dialog.getByRole("button", { name: "Cancel" }));
    await fitsViewport(hosty, dialog.getByRole("button", { name: "Ban" }));
    expect(await noSidewaysScroll(hosty)).toBe(true);

    await dialog.getByRole("button", { name: "Ban" }).click();
    await expect(dialog).toBeHidden();
    await fitsViewport(hosty, hosty.getByRole("button", { name: "Unban Ana" }));
    expect(await noSidewaysScroll(hosty)).toBe(true);

    await closeAll(pages);
  });
});
