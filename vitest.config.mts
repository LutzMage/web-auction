import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

if (existsSync(".env")) process.loadEnvFile(); // same .env the server reads

// Tests always use a separate database: the development one's name plus "_test" (auction → auction_test).
const testDatabaseUrl = new URL(process.env.DATABASE_URL!);
testDatabaseUrl.pathname += "_test";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    env: { DATABASE_URL: testDatabaseUrl.href },
    globalSetup: ["./vitest.global-setup.ts"],
  },
});
