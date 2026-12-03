import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { roomMembers, rooms, users } from "@/db/schema";
import { isRoomCode, normalizeRoomCode } from "@/lib/room-code";
import { redis } from "@/lib/redis";
import { generateRoomCode } from "./room-code";

export type RoomView = {
  id: string;
  code: string;
  masterId: string;
  members: { userId: string; name: string; isMaster: boolean }[];
};

export type JoinError = "not_found" | "full" | "seated" | "rate_limited";
type JoinResult = { ok: true; code: string } | { ok: false; error: JoinError };

const SEATS = 6;
const FAILED_JOINS_ALLOWED = 10;
const FAILED_JOINS_WINDOW_SECONDS = 60;

function seatOf(userId: string, q: Pick<typeof db, "select"> = db) {
  return q
    .select({ roomId: rooms.id, code: rooms.code })
    .from(roomMembers)
    .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
    .where(and(eq(roomMembers.userId, userId), isNull(roomMembers.leftAt)))
    .then(([seat]) => seat ?? null);
}

function seatedIn(roomId: string, q: Pick<typeof db, "select">) {
  return q
    .select({ n: count() })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), isNull(roomMembers.leftAt)))
    .then(([row]) => row.n);
}

// The partial unique index on room_members.user_id is the last line of defense: a player racing into
// two seats at once passes both "already seated?" checks, and the second insert fails here.
function isSeatedViolation(err: unknown) {
  const cause = (err as { cause?: { code?: string; constraint_name?: string } }).cause;
  return cause?.code === "23505" && cause.constraint_name === "room_members_seated_user_key";
}

export function currentSeat(userId: string): Promise<{ roomId: string; code: string } | null> {
  return seatOf(userId);
}

/** The open room with this code (typed or from a URL, normalized here) and its members in seat order. */
export async function getOpenRoom(input: string): Promise<RoomView | null> {
  const code = normalizeRoomCode(input);
  if (!isRoomCode(code)) return null;
  const [room] = await db
    .select({ id: rooms.id, code: rooms.code, masterId: rooms.masterId })
    .from(rooms)
    .where(and(eq(rooms.code, code), isNull(rooms.closedAt)));
  if (!room) return null;
  const members = await db
    .select({ userId: roomMembers.userId, name: users.name })
    .from(roomMembers)
    .innerJoin(users, eq(users.id, roomMembers.userId))
    .where(and(eq(roomMembers.roomId, room.id), isNull(roomMembers.leftAt)))
    .orderBy(asc(roomMembers.joinedAt));
  return { ...room, members: members.map((m) => ({ ...m, isMaster: m.userId === room.masterId })) };
}

export async function createRoom(userId: string): Promise<{ ok: true; code: string } | { ok: false; error: "seated" }> {
  try {
    return await db.transaction(async (tx) => {
      if (await seatOf(userId, tx)) return { ok: false, error: "seated" } as const;
      let room: { id: string; code: string } | undefined;
      // ON CONFLICT DO NOTHING rather than catching the unique violation, which would abort the transaction.
      // The only possible conflict is a code already used by an open room, so draw another one.
      while (!room) {
        [room] = await tx
          .insert(rooms)
          .values({ code: generateRoomCode(), masterId: userId })
          .onConflictDoNothing()
          .returning({ id: rooms.id, code: rooms.code });
      }
      await tx.insert(roomMembers).values({ roomId: room.id, userId });
      return { ok: true, code: room.code } as const;
    });
  } catch (err) {
    if (isSeatedViolation(err)) return { ok: false, error: "seated" };
    throw err;
  }
}

/** Takes a seat by code. At most 10 codes that seat nobody (not found, full) per minute per player. */
export async function joinRoom(userId: string, input: string): Promise<JoinResult> {
  const failsKey = `join-fails:${userId}`;
  // Checked before the database, so guessing codes in bulk costs one Redis read per attempt.
  if (Number(await redis.get(failsKey)) >= FAILED_JOINS_ALLOWED) return { ok: false, error: "rate_limited" };

  const result = await takeSeat(userId, normalizeRoomCode(input));
  if (!result.ok && result.error !== "seated") {
    // Fixed window from the first failure: SET NX starts the counter with its expiry, INCR counts.
    // shortcut: concurrent attempts can each pass the read above, so a burst may get a few extra tries; use a Lua script if that matters.
    await redis.multi().set(failsKey, 0, "EX", FAILED_JOINS_WINDOW_SECONDS, "NX").incr(failsKey).exec();
  }
  return result;
}

async function takeSeat(userId: string, code: string): Promise<JoinResult> {
  if (!isRoomCode(code)) return { ok: false, error: "not_found" };
  try {
    return await db.transaction(async (tx): Promise<JoinResult> => {
      const seat = await seatOf(userId, tx);
      if (seat) return seat.code === code ? { ok: true, code } : { ok: false, error: "seated" };

      // The row lock serializes everyone joining or leaving this room: a second player racing for the last
      // seat waits here until the first commits, and then counts their seat. If a leave closed the room
      // meanwhile, Postgres re-checks closed_at after the wait and the room is not found.
      const [room] = await tx
        .select({ id: rooms.id })
        .from(rooms)
        .where(and(eq(rooms.code, code), isNull(rooms.closedAt)))
        .for("update");
      if (!room) return { ok: false, error: "not_found" };
      if ((await seatedIn(room.id, tx)) >= SEATS) return { ok: false, error: "full" };

      await tx.insert(roomMembers).values({ roomId: room.id, userId });
      return { ok: true, code };
    });
  } catch (err) {
    if (isSeatedViolation(err)) return { ok: false, error: "seated" };
    throw err;
  }
}

/** Frees the player's seat, and closes the room when it was the last one. Null when they had no seat. */
export async function leaveRoom(userId: string): Promise<{ roomId: string; closed: boolean } | null> {
  return db.transaction(async (tx) => {
    const [seat] = await tx
      .update(roomMembers)
      .set({ leftAt: sql`now()` })
      .where(and(eq(roomMembers.userId, userId), isNull(roomMembers.leftAt)))
      .returning({ roomId: roomMembers.roomId });
    if (!seat) return null;

    // Same row lock as takeSeat, taken before counting: a join that already counted this seat commits
    // first and is counted here, so the room never closes with someone seated in it.
    await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, seat.roomId)).for("update");
    if ((await seatedIn(seat.roomId, tx)) > 0) return { roomId: seat.roomId, closed: false };

    await tx.update(rooms).set({ closedAt: sql`now()` }).where(eq(rooms.id, seat.roomId));
    return { roomId: seat.roomId, closed: true };
  });
}
