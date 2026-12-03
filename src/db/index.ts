import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

// shortcut: each dev hot reload of this file opens a new pool; cache it on globalThis if Postgres runs out of connections.
export const db = drizzle(process.env.DATABASE_URL!, { schema, casing: "snake_case" });
