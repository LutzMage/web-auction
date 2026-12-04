import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  createdAt: timestamp().notNull().defaultNow(),
});

// Index predicates and checks use raw column names: they are plain SQL, outside Drizzle's casing.
export const rooms = pgTable(
  "rooms",
  {
    id: uuid().primaryKey().defaultRandom(),
    code: text().notNull(),
    masterId: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp().notNull().defaultNow(),
    closedAt: timestamp(), // null while open; rooms are closed, never deleted
  },
  (t) => [
    // Join by code: WHERE code = $1 AND closed_at IS NULL. Also rejects a duplicate open code;
    // closed rooms drop out of the index, so their codes can be drawn again.
    uniqueIndex("rooms_open_code_key").on(t.code).where(sql`closed_at IS NULL`),
    // 6 characters from 23456789ABCDEFGHJKMNPQRSTUVWXYZ (no 0, O, 1, I, L). Codes are stored normalized.
    check("rooms_code_format", sql`code ~ '^[2-9A-HJKMNP-Z]{6}$'`),
  ],
);

export const roomMembers = pgTable(
  "room_members",
  {
    roomId: uuid()
      .notNull()
      .references(() => rooms.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    joinedAt: timestamp().notNull().defaultNow(),
    leftAt: timestamp(), // null while seated
  },
  (t) => [
    // A row per stay, so (room, user) repeats; joined_at tells the stays apart. A natural key instead of
    // a surrogate id: rows are always found by room and user, and it doubles as the room's history index.
    primaryKey({ columns: [t.roomId, t.userId, t.joinedAt] }),
    // One seat per player: rejects a second open stay anywhere. Also serves
    // "where is this player seated?": WHERE user_id = $1 AND left_at IS NULL.
    uniqueIndex("room_members_seated_user_key").on(t.userId).where(sql`left_at IS NULL`),
    // Seat count and member list: WHERE room_id = $1 AND left_at IS NULL (ORDER BY joined_at).
    index("room_members_seated_room_idx").on(t.roomId, t.joinedAt).where(sql`left_at IS NULL`),
  ],
);

export const roomBans = pgTable(
  "room_bans",
  {
    roomId: uuid()
      .notNull()
      .references(() => rooms.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    bannedBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Banning twice is a no-op (ON CONFLICT DO NOTHING); unbanning deletes the row, so no history.
    // Serves "is this player banned here?" on join: WHERE room_id = $1 AND user_id = $2,
    // and the room's ban list by its room_id prefix. Small per room, so no other index.
    primaryKey({ columns: [t.roomId, t.userId] }),
  ],
);

export const messages = pgTable(
  "messages",
  {
    // The identity gives every message a total order, so ties in created_at don't matter.
    // mode "number": safe up to 2^53, far beyond any chat volume, and the page can sort by it.
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    roomId: uuid()
      .notNull()
      .references(() => rooms.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    body: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Last 50 of a room: WHERE room_id = $1 ORDER BY id DESC LIMIT 50. Grows without limit,
    // but this stays a short backward index scan per room however many rows the table holds.
    index("messages_room_id_idx").on(t.roomId, t.id),
    // The server trims before storing; this keeps empty or oversized bodies out even through a bug.
    check("messages_body_length", sql`char_length(body) BETWEEN 1 AND 500`),
  ],
);
