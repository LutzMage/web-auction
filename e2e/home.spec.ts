import { expect, test } from "@playwright/test";

test("a guest signs in and reaches the real-time server", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in as a guest" }).click();
  await page.getByLabel("Nickname").fill("Playwright");
  await page.getByRole("button", { name: "Sign in with Guest" }).click();

  await expect(page.getByText("Signed in as Playwright")).toBeVisible();
  await expect(page.getByText("Real-time server: connected")).toBeVisible();
});
