import { type Browser, type Page, expect, test } from "@playwright/test";

// Chromium plays a made-up camera and microphone and accepts the permission prompt by itself, so no real device is used.
// WebRtcHideLocalIpsWithMdns off: headless Chromium in WSL otherwise can't find the other browser's local address.
test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--disable-features=WebRtcHideLocalIpsWithMdns"],
  },
});

async function newPlayer(browser: Browser, baseURL: string | undefined, name: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, permissions: ["camera", "microphone"] });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in as a guest" }).click();
  await page.getByLabel("Nickname").fill(name);
  await page.getByRole("button", { name: "Sign in with Guest" }).click();
  await expect(page.getByText(`Signed in as ${name}`)).toBeVisible();
  return page;
}

async function room(browser: Browser, baseURL: string | undefined, names: string[]) {
  const pages = await Promise.all(names.map((n) => newPlayer(browser, baseURL, n)));
  const [host, ...others] = pages;
  await host.getByRole("button", { name: "Create a room" }).click();
  await expect(host).toHaveURL(/\/rooms\/[A-Z0-9]{6}$/);
  const code = (await host.getByTestId("room-code").innerText()).trim();
  for (const p of others) {
    await p.getByLabel("Join with a code").fill(code);
    await p.getByRole("button", { name: "Join", exact: true }).click();
    await expect(p).toHaveURL(`/rooms/${code}`);
  }
  await expect(host.getByRole("listitem")).toHaveCount(names.length);
  return pages;
}

const camera = (p: Page) => p.getByRole("button", { name: "Camera", exact: true });
const mic = (p: Page) => p.getByRole("button", { name: "Mic", exact: true });
const videoOf = (p: Page, name: string) => p.getByLabel(`${name}'s camera`);
// No sideways scroll, and a control at least 44px tall.
const fits = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const tall = async (l: ReturnType<Page["getByRole"]>) => ((await l.boundingBox())?.height ?? 0) >= 44;
const chip = (p: Page, name: string) => p.getByRole("listitem").filter({ hasText: name }).getByRole("img", { name: /^Microphone/ });
// Frames are arriving: a video element knows its size only once it has decoded one.
const playing = (video: ReturnType<typeof videoOf>) => expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20_000 }).toBeGreaterThan(0);

test.describe("camera and microphone", () => {
  test.setTimeout(120_000);

  test("two players see each other's video, and the toggles work both ways", async ({ browser, baseURL }) => {
    const [host, guest] = await room(browser, baseURL, ["Hosty", "Guesty"]);

    // Everything starts off, and every tile shows its microphone state as text.
    for (const p of [host, guest]) {
      await expect(camera(p)).toHaveAttribute("aria-pressed", "false");
      await expect(mic(p)).toHaveAttribute("aria-pressed", "false");
      await expect(chip(p, "Guesty")).toHaveAttribute("aria-label", "Microphone off");
    }

    // Camera on, by keyboard: the label never changes, the pressed state does.
    await camera(host).focus();
    await host.keyboard.press("Enter");
    await expect(camera(host)).toHaveAttribute("aria-pressed", "true");
    await camera(guest).click();
    await expect(camera(guest)).toHaveAttribute("aria-pressed", "true");

    // Each page plays the other's video, and its own is mirrored.
    await playing(videoOf(host, "Guesty"));
    await playing(videoOf(guest, "Hosty"));
    await playing(videoOf(host, "Hosty"));
    await expect(videoOf(host, "Hosty")).toHaveClass(/-scale-x-100/);
    await expect(videoOf(host, "Guesty")).not.toHaveClass(/-scale-x-100/);

    // Microphone on: the other page shows the chip as on. Sound has no picture, so this is the server's state.
    await mic(guest).click();
    await expect(mic(guest)).toHaveAttribute("aria-pressed", "true");
    await expect(chip(host, "Guesty")).toHaveAttribute("aria-label", "Microphone on");
    await expect(chip(host, "Hosty")).toHaveAttribute("aria-label", "Microphone off");

    // Turning the camera off removes the video on the other page and releases the device here.
    await camera(guest).click();
    await expect(camera(guest)).toHaveAttribute("aria-pressed", "false");
    await expect(videoOf(host, "Guesty")).toHaveCount(0);
    await expect(videoOf(guest, "Guesty")).toHaveCount(0);
    await expect(mic(guest)).toHaveAttribute("aria-pressed", "true"); // each one is separate
    // And on again: the same connection carries it, with no new setup.
    await camera(guest).click();
    await playing(videoOf(host, "Guesty"));

    await mic(guest).click();
    await expect(chip(host, "Guesty")).toHaveAttribute("aria-label", "Microphone off");

    for (const p of [host, guest]) await p.context().close();
  });

  test("a refused permission or a missing device keeps the toggle off", async ({ browser, baseURL }) => {
    const [host, guest] = await room(browser, baseURL, ["Hosty", "Guesty"]);
    // The page's own getUserMedia answers like a browser that blocked the camera and has no microphone.
    await guest.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async (c?: MediaStreamConstraints) => {
        throw new DOMException("x", c?.video ? "NotAllowedError" : "NotFoundError");
      };
    });

    await camera(guest).click();
    await expect(guest.getByText("Your browser blocked the camera. Allow it in the site settings, then try again.")).toBeVisible();
    await expect(camera(guest)).toHaveAttribute("aria-pressed", "false");
    await mic(guest).click();
    await expect(guest.getByText("No microphone found.")).toBeVisible();
    await expect(mic(guest)).toHaveAttribute("aria-pressed", "false");

    // Chat, and everyone else's video, keep working.
    await camera(host).click();
    await playing(videoOf(host, "Hosty"));
    await expect(videoOf(guest, "Hosty")).toBeVisible();
    await guest.getByRole("textbox", { name: "Message" }).fill("still here");
    await guest.getByRole("button", { name: "Send" }).click();
    await expect(host.getByRole("log", { name: "Chat messages" })).toContainText("still here");

    for (const p of [host, guest]) await p.context().close();
  });

  test("AC-09: a second tab takes the call, the first says so, and Use the call here brings it back", async ({ browser, baseURL }) => {
    const [host, tab1] = await room(browser, baseURL, ["Hosty", "Guesty"]);
    await camera(tab1).click();
    await playing(videoOf(host, "Guesty"));

    // The newest tab takes the call: the first stops its camera, and nobody sees Guesty's video any more.
    const tab2 = await tab1.context().newPage();
    await tab2.goto(tab1.url());
    await expect(camera(tab2)).toHaveAttribute("aria-pressed", "false");
    await expect(tab1.getByText("The call is in your other tab")).toBeVisible();
    await expect(camera(tab1)).toHaveCount(0);
    await expect(mic(tab1)).toHaveCount(0);
    await expect(videoOf(host, "Guesty")).toHaveCount(0);

    // At 360px the line and the button fit, and the button is at least 44px tall.
    await tab1.setViewportSize({ width: 360, height: 800 });
    expect(await fits(tab1)).toBe(true);
    expect(await tall(tab1.getByRole("button", { name: "Use the call here" }))).toBe(true);
    await tab1.setViewportSize({ width: 1280, height: 720 });

    // With the keyboard alone: the button takes focus, Enter presses it.
    await tab1.getByRole("button", { name: "Use the call here" }).focus();
    await tab1.keyboard.press("Enter");
    await expect(camera(tab1)).toHaveAttribute("aria-pressed", "false");
    await expect(tab2.getByText("The call is in your other tab")).toBeVisible();
    await expect(camera(tab2)).toHaveCount(0);
    await camera(tab1).click();
    await playing(videoOf(host, "Guesty"));

    // The tab that holds the call closes: the other one isn't stuck without a way back in.
    await tab2.getByRole("button", { name: "Use the call here" }).click();
    await expect(tab1.getByText("The call is in your other tab")).toBeVisible();
    await tab2.close();
    await expect(tab1.getByText("The call isn't on this tab")).toBeVisible();
    await tab1.getByRole("button", { name: "Use the call here" }).click();
    await expect(mic(tab1)).toHaveAttribute("aria-pressed", "false");

    for (const p of [host, tab1]) await p.context().close();
  });

  test("AC-05 and AC-06: a muted player's microphone goes off and its toggle is disabled, and the ring follows the sound", async ({ browser, baseURL }) => {
    const [host, guest] = await room(browser, baseURL, ["Hosty", "Guesty"]);
    const ring = (p: Page) => p.getByRole("listitem").filter({ hasText: "Guesty" }).locator("[data-speaking]");

    // The fake microphone beeps: the ring shows on Guesty's own page and on Hosty's, and never on the others' tiles.
    await expect(ring(host)).toHaveCount(0);
    await mic(guest).click();
    await expect(chip(host, "Guesty")).toHaveAttribute("aria-label", "Microphone on");
    await expect(ring(guest)).toBeAttached({ timeout: 15_000 });
    await expect(ring(host)).toBeAttached({ timeout: 15_000 });
    await camera(guest).click();

    await host.getByRole("button", { name: "Manage Guesty" }).click();
    await host.getByRole("button", { name: "Mute for 5 minutes" }).click();

    // The microphone is off on every page, the button is disabled and says until when, and the camera stays on.
    await expect(guest.getByText(/Muted until \d\d:\d\d/).first()).toBeVisible();
    await expect(mic(guest)).toBeDisabled();
    await expect(mic(guest)).toHaveAttribute("aria-pressed", "false");
    await expect(chip(host, "Guesty")).toHaveAttribute("aria-label", "Microphone off");
    await expect(chip(guest, "Guesty")).toHaveAttribute("aria-label", "Microphone off");
    await expect(camera(guest)).toHaveAttribute("aria-pressed", "true");
    await guest.setViewportSize({ width: 360, height: 800 });
    expect(await fits(guest)).toBe(true);
    expect(await tall(mic(guest))).toBe(true);
    await guest.setViewportSize({ width: 1280, height: 720 });
    await playing(videoOf(host, "Guesty"));
    await expect(ring(host)).toHaveCount(0);
    await expect(ring(guest)).toHaveCount(0);

    // Unmuting brings the button back, and the microphone stays off until Guesty turns it on.
    await host.getByRole("button", { name: "Manage Guesty" }).click();
    await host.getByRole("button", { name: "Unmute" }).click();
    await expect(mic(guest)).toBeEnabled();
    await expect(mic(guest)).toHaveAttribute("aria-pressed", "false");
    await expect(chip(host, "Guesty")).toHaveAttribute("aria-label", "Microphone off");
    await mic(guest).click();
    await expect(chip(host, "Guesty")).toHaveAttribute("aria-label", "Microphone on");

    for (const p of [host, guest]) await p.context().close();
  });

  // Six cameras at once is heavy for a laptop, so it runs with the slow tests.
  test("@slow six players each play the other five videos", async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
    const names = ["Hosty", "Ana", "Bruno", "Cleo", "Dan", "Eve"];
    const pages = await room(browser, baseURL, names);
    for (const p of pages) await camera(p).click();
    for (const [i, p] of pages.entries()) {
      for (const [j, name] of names.entries()) if (i !== j) await playing(videoOf(p, name));
    }
    for (const p of pages) await p.context().close();
  });
});

