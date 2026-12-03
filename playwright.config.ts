import { defineConfig, devices } from "@playwright/test";

// Runs against the dev server that's already running (npm run dev). Only one `next dev` can run
// per folder, so Playwright never starts its own. Each test signs in fresh guests, so tests don't
// share rooms or players, but their rows stay in the development database.
export default defineConfig({
  testDir: "./e2e",
  use: {
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
