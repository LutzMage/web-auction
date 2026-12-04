import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { db } from ".";

test("tests run against the test database, migrated", async () => {
  const [row] = await db.execute<{ name: string; users: string | null }>(
    sql`select current_database() as name, to_regclass('users')::text as users`,
  );
  expect(row.name).toMatch(/_test$/);
  expect(row.users).toBe("users");
});
