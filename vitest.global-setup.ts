import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import Redis from "ioredis";
import type { TestProject } from "vitest/node";

// Brings the test database up to the latest migration once, before any test file runs, and empties test Redis.
export default async function setup(project: TestProject) {
  const url = project.config.env.DATABASE_URL;
  // Tests create and delete rows freely, so refuse to run against anything but a test database.
  if (!url || !new URL(url).pathname.endsWith("_test")) {
    throw new Error(`Tests must use a database whose name ends in _test, got ${url ? new URL(url).pathname : "none"}`);
  }
  const db = drizzle(url);
  try {
    await migrate(db, { migrationsFolder: "drizzle" });
  } finally {
    await db.$client.end();
  }

  // Grace deadlines, auctions and breaks left by earlier runs expire later, and the sweeps the tests call
  // would then work through all of them first (hundreds of seats freed one by one, timing tests out).
  const redisUrl = project.config.env.REDIS_URL;
  if (!redisUrl || new URL(redisUrl).pathname !== "/1") {
    throw new Error(`Tests must use Redis database 1, got ${redisUrl ? new URL(redisUrl).pathname : "none"}`);
  }
  const redis = new Redis(redisUrl);
  try {
    await redis.flushdb();
  } finally {
    redis.disconnect();
  }
}
