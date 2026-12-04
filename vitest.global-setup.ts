import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { TestProject } from "vitest/node";

// Brings the test database up to the latest migration once, before any test file runs.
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
}
