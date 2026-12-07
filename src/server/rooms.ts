import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { gamePlayers, games, roomBans, roomMembers, rooms, users } from "@/db/schema";
import type { Member } from "@/lib/events";
import { isRoomCode, normalizeRoomCode } from "@/lib/room-code";
import { redis } from "@/lib/redis";
import { dropAuction, TURN_STARTS_KEY } from "./auction";
import { abandonGame, activePlayers, endIfTooFewActive, gameCards } from "./game";
import { clearGrace, startGrace } from "./grace";
import { clearMute } from "./mute";
import { generateRoomCode } from "./room-code";
import { CARDS_PER_PLAYER, score } from "./scoring";

export type RoomView = {
  id: string;
  code: string;
  masterId: string;
  // What the database knows; online, mutedUntil and call come from the sockets and Redis.
  members: Omit<Member, "online" | "mutedUntil" | "call">[];
};

export type JoinError = "not_found" | "full" | "seated" | "rate_limited" | "banned";
type JoinResult = { ok: true; code: string; roomId: string } | { ok: false; error: JoinError };
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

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
  return room ? { ...room, members: await seatedMembers(room.id) } : null;
}

/** Who holds a seat in the room, in seat order, with their money, points, cards and status in its running game. */
export async function seatedMembers(roomId: string): Promise<RoomView["members"]> {
  const rows = await db
    .select({
      userId: roomMembers.userId,
      name: users.name,
      isMaster: sql<boolean>`${users.id} = ${rooms.masterId}`,
      gameId: games.id,
      // Null for a player watching the game: they joined during it (no row), or were banned from it.
      money: gamePlayers.money,
    })
    .from(roomMembers)
    .innerJoin(users, eq(users.id, roomMembers.userId))
    .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
    .leftJoin(games, and(eq(games.roomId, roomMembers.roomId), eq(games.status, "running")))
    .leftJoin(
      gamePlayers,
      and(eq(gamePlayers.gameId, games.id), eq(gamePlayers.userId, roomMembers.userId), eq(gamePlayers.banned, false)),
    )
    .where(and(eq(roomMembers.roomId, roomId), isNull(roomMembers.leftAt)))
    .orderBy(asc(roomMembers.joinedAt));

  const gameId = rows[0]?.gameId;
  const [cards, active] = gameId ? await Promise.all([gameCards(db, gameId), activePlayers(db, gameId)]) : [[], []];
  return rows.map(({ userId, name, isMaster, money }) => {
    if (!gameId) return { userId, name, isMaster, money: null, points: null, families: null, status: null };
    if (money === null) return { userId, name, isMaster, money, points: null, families: null, status: "watching" };
    const mine = cards.filter((c) => c.buyerId === userId);
    // Done first: a player with 4 cards isn't active either, whatever their money.
    const status = mine.length >= CARDS_PER_PLAYER ? "done" : active.some((p) => p.userId === userId) ? "playing" : "out";
    return { userId, name, isMaster, money, ...score(mine), status };
  });
}

/** Players banned from the room, oldest ban first. */
export function bannedPlayers(roomId: string): Promise<{ userId: string; name: string }[]> {
  return db
    .select({ userId: roomBans.userId, name: users.name })
    .from(roomBans)
    .innerJoin(users, eq(users.id, roomBans.userId))
    .where(eq(roomBans.roomId, roomId))
    .orderBy(asc(roomBans.createdAt));
}

/** Whether the player is banned from the room. Also for the server-rendered room page. */
export function isBanned(roomId: string, userId: string, q: Pick<typeof db, "select"> = db): Promise<boolean> {
  return q
    .select({ userId: roomBans.userId })
    .from(roomBans)
    .where(and(eq(roomBans.roomId, roomId), eq(roomBans.userId, userId)))
    .then((rows) => rows.length > 0);
}

/** Whether a code belongs to an open room, only to closed ones, or to none. */
export async function roomCodeStatus(input: string): Promise<"open" | "closed" | null> {
  const code = normalizeRoomCode(input);
  if (!isRoomCode(code)) return null;
  const found = await db.select({ closedAt: rooms.closedAt }).from(rooms).where(eq(rooms.code, code));
  if (found.length === 0) return null;
  return found.some((r) => r.closedAt === null) ? "open" : "closed";
}

/** Every seat held anywhere, to give each a grace deadline when the server starts. */
export function allSeats(): Promise<{ roomId: string; userId: string }[]> {
  return db
    .select({ roomId: roomMembers.roomId, userId: roomMembers.userId })
    .from(roomMembers)
    .where(isNull(roomMembers.leftAt));
}

export async function createRoom(
  userId: string,
): Promise<{ ok: true; code: string; roomId: string } | { ok: false; error: "seated" }> {
  try {
    const result = await db.transaction(async (tx) => {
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
      return { ok: true, code: room.code, roomId: room.id } as const;
    });
    // A new seat starts with the grace, so a player who never connects doesn't hold it forever.
    if (result.ok) await startGrace(result.roomId, userId);
    return result;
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
  let newSeat = false;
  try {
    const result = await db.transaction(async (tx): Promise<JoinResult> => {
      const seat = await seatOf(userId, tx);
      if (seat) return seat.code === code ? { ok: true, code, roomId: seat.roomId } : { ok: false, error: "seated" };

      // The row lock serializes everyone joining or leaving this room: a second player racing for the last
      // seat waits here until the first commits, and then counts their seat. If a leave closed the room
      // meanwhile, Postgres re-checks closed_at after the wait and the room is not found.
      const [room] = await tx
        .select({ id: rooms.id })
        .from(rooms)
        .where(and(eq(rooms.code, code), isNull(rooms.closedAt)))
        .for("update");
      if (!room) return { ok: false, error: "not_found" };
      // Under the lock a ban takes too, so a ban committed before this point is seen here. Before the
      // seat count, so a banned player hears "banned", not "full".
      if (await isBanned(room.id, userId, tx)) return { ok: false, error: "banned" };
      if ((await seatedIn(room.id, tx)) >= SEATS) return { ok: false, error: "full" };

      await tx.insert(roomMembers).values({ roomId: room.id, userId });
      newSeat = true;
      return { ok: true, code, roomId: room.id };
    });
    // Only for a new seat: a player already sitting here may be online, and a deadline would end their stay.
    if (result.ok && newSeat) await startGrace(result.roomId, userId);
    return result;
  } catch (err) {
    if (isSeatedViolation(err)) return { ok: false, error: "seated" };
    throw err;
  }
}

type Left = { roomId: string; closed: boolean; ended: boolean };

/**
 * Frees the player's seat, and closes the room when it was the last one. A room master's role passes to
 * the player seated longest. Between turns, the game ends if fewer than 2 players can still play; a room that
 * closes abandons its game. Null when they had no seat.
 * With `roomId`, only a seat in that room: the grace sweep must not free a seat the player took since.
 */
export async function leaveRoom(userId: string, roomId?: string): Promise<Left | null> {
  const left = await db.transaction((tx) => leaveRoomIn(tx, userId, roomId));
  if (left) await afterLeave(left, userId);
  return left;
}

/** What a leave does in Redis, after its commit. A ban runs it too. */
export async function afterLeave(left: Left, userId: string): Promise<void> {
  await clearGrace(left.roomId, userId);
  // The room lock orders a sale racing this: one that locks first sells; one that locks after sees the room closed.
  if (left.closed) await dropAuction(left.roomId);
  // After the commit: a sweep that claims the break first finds no running game, and starts nothing.
  if (left.ended) await redis.zrem(TURN_STARTS_KEY, left.roomId);
}

/** leaveRoom inside the caller's transaction, for a ban. The caller runs afterLeave after the commit. */
export async function leaveRoomIn(tx: Tx, userId: string, roomId?: string): Promise<Left | null> {
  const [seat] = await tx
    .update(roomMembers)
    .set({ leftAt: sql`now()` })
    .where(
      and(
        eq(roomMembers.userId, userId),
        isNull(roomMembers.leftAt),
        roomId === undefined ? undefined : eq(roomMembers.roomId, roomId),
      ),
    )
    .returning({ roomId: roomMembers.roomId });
  if (!seat) return null;

  // Same row lock as takeSeat, taken before counting: a join that already counted this seat commits
  // first and is counted here, so the room never closes with someone seated in it. master_id is read
  // under the lock too: a hand-over to this player that committed while we waited is seen, and passed on.
  const [room] = await tx
    .select({ masterId: rooms.masterId })
    .from(rooms)
    .where(eq(rooms.id, seat.roomId))
    .for("update");
  // Seated longest in the current stay: a rejoin is a new row with a new joined_at.
  const [heir] = await tx
    .select({ userId: roomMembers.userId })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, seat.roomId), isNull(roomMembers.leftAt)))
    .orderBy(asc(roomMembers.joinedAt))
    .limit(1);
  if (heir) {
    // In this transaction, so the room is never without a seated master while players remain. The mute
    // goes under the lock too, so a mute by the old master can't land after it (see muteMember).
    if (room.masterId === userId) {
      await tx.update(rooms).set({ masterId: heir.userId }).where(eq(rooms.id, seat.roomId));
      await clearMute(seat.roomId, heir.userId); // a room master can't be muted
    }
    // Under the lock, with this seat already freed: the leaver no longer counts as active.
    return { roomId: seat.roomId, closed: false, ended: await endIfTooFewActive(tx, seat.roomId) };
  }

  await tx.update(rooms).set({ closedAt: sql`now()` }).where(eq(rooms.id, seat.roomId));
  await abandonGame(tx, seat.roomId);
  return { roomId: seat.roomId, closed: true, ended: false };
}
