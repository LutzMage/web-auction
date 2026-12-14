import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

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
    userId: uuid().references(() => users.id), // null: an auction master line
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

// What goes up for auction: the 34 cards, seeded by a migration. Amounts are whole dollars.
export const items = pgTable(
  "items",
  {
    id: text().primaryKey(), // the card's id in sharp-tcg, e.g. sokrig_warrior
    name: text().notNull(),
    family: text().notNull(), // no CHECK on the value: more families may come
    startingPrice: integer().notNull(),
    points: integer().notNull(), // by rarity, like the price: C 20, B 40, A 60, S 80
  },
  () => [
    check("items_starting_price_positive", sql`starting_price > 0`),
    check("items_points_positive", sql`points > 0`),
  ],
);

export const games = pgTable(
  "games",
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => rooms.id),
    status: text().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }), // null while running
  },
  (t) => [
    // One running game per room: a second start fails here even if two requests race.
    // Also serves "the room's running game": WHERE room_id = $1 AND status = 'running'.
    uniqueIndex("games_running_room_key").on(t.roomId).where(sql`status = 'running'`),
    // The room's last game, running or finished, on every room:enter and game broadcast:
    // WHERE room_id = $1 ORDER BY started_at DESC LIMIT 1. Games pile up per room without limit.
    index("games_room_started_idx").on(t.roomId, t.startedAt),
    check("games_status", sql`status IN ('running', 'finished', 'abandoned')`),
  ],
);

export const gamePlayers = pgTable(
  "game_players",
  {
    gameId: uuid()
      .notNull()
      .references(() => games.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    money: integer().notNull().default(800),
    banned: boolean().notNull().default(false),
    points: integer(), // final score, written when the game ends
    place: integer(), // final place, written when the game ends
  },
  (t) => [
    // Serves a player's row (WHERE game_id = $1 AND user_id = $2) and a game's players by its game_id prefix.
    primaryKey({ columns: [t.gameId, t.userId] }),
    // Stops a bug from spending money the player doesn't have: the sale's UPDATE fails instead.
    check("game_players_money_nonnegative", sql`money >= 0`),
  ],
);

export const sales = pgTable(
  "sales",
  {
    // The auction's id, given by the server: closing the same auction twice hits this key (ON CONFLICT DO NOTHING).
    id: uuid().primaryKey(),
    gameId: uuid()
      .notNull()
      .references(() => games.id),
    roomId: uuid()
      .notNull()
      .references(() => rooms.id),
    itemId: text()
      .notNull()
      .references(() => items.id),
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    markedId: uuid()
      .notNull()
      .references(() => users.id),
    price: integer().notNull(),
    soldAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A card sells once per game. Its game_id prefix serves the game's sales, a player's sales in it
    // (AND buyer_id = $2) and its last sale (ORDER BY sold_at DESC LIMIT 1): a game holds at most one
    // sale per item (34 today), so filtering and sorting them needs no further index.
    unique("sales_game_item_key").on(t.gameId, t.itemId),
    check("sales_price_positive", sql`price > 0`),
  ],
);

// One row per auction master read of a player's message. Grows with every message during auctions.
export const readings = pgTable(
  "readings",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    messageId: bigint({ mode: "number" })
      .notNull()
      .references(() => messages.id),
    gameId: uuid()
      .notNull()
      .references(() => games.id),
    result: text().notNull(), // offer, not_offer, unclear or failed
    failure: text(), // why a failed read failed (timeout, unreachable, ...); null otherwise
    // As the model read it, before the server's checks: "a trillion" must still be stored, so bigint, not integer.
    amount: bigint({ mode: "number" }),
    language: text(), // en or es; null when the read failed
    verdict: text(), // accepted or the refusal reason; null when there was no offer
    inputTokens: integer(), // null when a failed read has no usage
    cacheReadTokens: integer(), // the reused prompt tokens; null when Strata doesn't report them
    outputTokens: integer(),
    latencyMs: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A message is read once: a second row would double the game's totals. Also finds a message's reading.
    unique("readings_message_key").on(t.messageId),
    // A game's totals when it ends: WHERE game_id = $1, summing tokens and time.
    index("readings_game_id_idx").on(t.gameId),
    check("readings_result", sql`result IN ('offer', 'not_offer', 'unclear', 'failed')`),
    // A failed read has a reason and no language; a reading has a language and no reason.
    check("readings_failure", sql`(result = 'failed') = (failure IS NOT NULL)`),
    check("readings_language", sql`(result = 'failed') = (language IS NULL) AND (language IS NULL OR language IN ('en', 'es'))`),
    check("readings_offer_amount", sql`result <> 'offer' OR (amount IS NOT NULL AND amount > 0)`),
    // A verdict only exists for an offer, though an offer's row may be written before its verdict.
    check("readings_verdict", sql`verdict IS NULL OR result = 'offer'`),
    check(
      "readings_counts",
      sql`latency_ms >= 0 AND (input_tokens IS NULL OR input_tokens >= 0) AND (cache_read_tokens IS NULL OR cache_read_tokens >= 0) AND (output_tokens IS NULL OR output_tokens >= 0)`,
    ),
  ],
);
