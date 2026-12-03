import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

function connect() {
  return drizzle(process.env.DATABASE_URL!, { schema, casing: "snake_case" });
}

// One pool per process. Dev reloads re-run this module, and Next.js bundles it apart from server.ts,
// so without globalThis each copy would open its own pool until Postgres runs out of connections.
const store = globalThis as typeof globalThis & { db?: ReturnType<typeof connect> };

export const db = (store.db ??= connect());
