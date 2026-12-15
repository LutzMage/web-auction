import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

if (existsSync(".env")) process.loadEnvFile(); // same .env the server reads

// Tests always use a separate database: the development one's name plus "_test" (auction → auction_test).
const testDatabaseUrl = new URL(process.env.DATABASE_URL!);
testDatabaseUrl.pathname += "_test";

// And Redis database 1: the running dev server sweeps grace deadlines in database 0 and would eat the tests' entries.
const testRedisUrl = new URL(process.env.REDIS_URL!);
testRedisUrl.pathname = "/1";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["src/**/*.test.{ts,tsx}", "evals/**/*.test.ts"],
    env: { DATABASE_URL: testDatabaseUrl.href, REDIS_URL: testRedisUrl.href },
    globalSetup: ["./vitest.global-setup.ts"],
  },
});
