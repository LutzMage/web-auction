import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { messages, users } from "@/db/schema";
import type { ChatMessage, ChatSendReply } from "@/lib/events";
import { redis } from "@/lib/redis";
import { mutesOf } from "./mute";
import { currentSeat } from "./rooms";

const HISTORY = 50;
const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 10_000;

// Sliding window: a sorted set of the player's accepted sends, scored by time (ms). One script, so the
// drop-count-add runs atomically: two tabs sending at once can't both see 9 and both add a 10th.
// ARGV: now, cutoff (now - window; sends at or before it have left the window), limit, window, member.
const TAKE_SLOT = `
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ARGV[2])
if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call("ZADD", KEYS[1], ARGV[1], ARGV[5])
redis.call("PEXPIRE", KEYS[1], ARGV[4])
return 1`;

async function takeSlot(userId: string, now: number): Promise<boolean> {
  const taken = await redis.eval(TAKE_SLOT, 1, `chat-rate:${userId}`, now, now - RATE_WINDOW_MS, RATE_LIMIT, RATE_WINDOW_MS, randomUUID());
  return taken === 1;
}

export const AUCTION_MASTER_NAME = "Auction master";

// A left join: the auction master's lines have no user (spec 005).
function selectMessages() {
  return db
    .select({ id: messages.id, userId: messages.userId, name: users.name, body: messages.body, createdAt: messages.createdAt })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.userId));
}

type Row = { id: number; userId: string | null; name: string | null; body: string; createdAt: Date };

function toChatMessage({ id, userId, name, body, createdAt }: Row): ChatMessage {
  const sentAt = createdAt.toISOString();
  return userId === null
    ? { id, from: "auction_master", userId: null, name: AUCTION_MASTER_NAME, body, sentAt }
    : { id, from: "player", userId, name: name ?? "", body, sentAt };
}

/** The room's last 50 messages, oldest first. */
export async function lastMessages(roomId: string): Promise<ChatMessage[]> {
  const rows = await selectMessages().where(eq(messages.roomId, roomId)).orderBy(desc(messages.id)).limit(HISTORY);
  return rows.reverse().map(toChatMessage);
}

/**
 * Stores a message in the room where the player holds a seat, at most 10 per 10 seconds.
 * `body` must come from ChatSendPayload: trimmed, 1 to 500 characters. `now` is the rate limiter's clock.
 */
export async function sendMessage(
  userId: string,
  body: string,
  now = Date.now(),
): Promise<{ ok: true; roomId: string; message: ChatMessage } | Extract<ChatSendReply, { ok: false }>> {
  const seat = await currentSeat(userId);
  if (!seat) return { ok: false, error: "no_seat" };
  // Before the rate limit, so refused messages don't use up the player's 10 per 10 seconds.
  const [mutedUntil] = await mutesOf(seat.roomId, [userId], now);
  if (mutedUntil) return { ok: false, error: "muted", mutedUntil };
  // Only accepted sends count: a refused one takes no slot, so a retry works once the oldest send ages out.
  if (!(await takeSlot(userId, now))) return { ok: false, error: "rate_limited" };

  const [{ id }] = await db.insert(messages).values({ roomId: seat.roomId, userId, body }).returning({ id: messages.id });
  const [row] = await selectMessages().where(eq(messages.id, id));
  return { ok: true, roomId: seat.roomId, message: toChatMessage(row) };
}

/** Stores an auction master line in the room: no author, so mute and the rate limit don't apply. */
export async function storeLine(roomId: string, body: string): Promise<ChatMessage> {
  const [row] = await db.insert(messages).values({ roomId, userId: null, body }).returning({ id: messages.id, createdAt: messages.createdAt });
  return toChatMessage({ ...row, userId: null, name: null, body });
}
